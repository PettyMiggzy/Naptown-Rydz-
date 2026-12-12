-- Server-authoritative business logic.
-- Clients never write trips, sessions, breadcrumbs or the ledger directly; they call these RPCs.
-- Functions prefixed with `_` are internal and are not executable by app users (see 0005).
-- Errors are raised with SQLSTATE P0001 and a stable UPPER_SNAKE message the app can map.

-- ---------------------------------------------------------------------------------------------
-- Generic helpers
-- ---------------------------------------------------------------------------------------------

create function public._touch_updated_at() returns trigger
language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end $$;

create trigger profiles_touch before update on public.profiles
  for each row execute function public._touch_updated_at();
create trigger subscriptions_touch before update on public.subscriptions
  for each row execute function public._touch_updated_at();

-- Effective config: platform defaults with the market's overrides applied (null = defaults).
create function public._cfg(p_market text default null) returns public.platform_config
language sql stable set search_path = public as $$
  select jsonb_populate_record(c, coalesce((select m.config_overrides - 'id' from public.markets m where m.id = p_market), '{}'))
    from public.platform_config c where c.id
$$;

create function public._fail(p_code text, p_detail text default null) returns void
language plpgsql as $$
begin
  raise exception '%', p_code using errcode = 'P0001', detail = coalesce(p_detail, '');
end $$;

create function public._uid() returns uuid
language plpgsql stable as $$
declare v uuid := auth.uid();
begin
  if v is null then perform public._fail('NOT_AUTHENTICATED'); end if;
  return v;
end $$;

-- Overrides must name real platform_config columns with castable, non-negative values.
create function public._validate_market_overrides() returns trigger
language plpgsql set search_path = public as $$
declare k text; v jsonb; bad text[];
begin
  select array_agg(key) into bad
    from jsonb_object_keys(new.config_overrides) key
   where key = 'id' or key not in (select attname from pg_attribute
                                    where attrelid = 'public.platform_config'::regclass and attnum > 0 and not attisdropped);
  if bad is not null then perform public._fail('UNKNOWN_CONFIG_KEY', array_to_string(bad, ',')); end if;
  perform jsonb_populate_record(null::public.platform_config, new.config_overrides);   -- type check
  for k, v in select * from jsonb_each(new.config_overrides) loop
    if jsonb_typeof(v) = 'number' and v::numeric < 0 then perform public._fail('NEGATIVE_CONFIG_VALUE', k); end if;
  end loop;
  return new;
end $$;

create trigger markets_validate_overrides before insert or update of config_overrides on public.markets
  for each row execute function public._validate_market_overrides();

-- The market containing a point (cities win over their state via priority), or null.
create function public._market_id_at(p_point extensions.geography) returns text
language sql stable set search_path = public, extensions as $$
  select m.id from public.markets m
   where m.status <> 'DISABLED' and m.boundary is not null and st_covers(m.boundary, p_point::geometry)
   order by m.priority, (m.status = 'LIVE') desc, m.id limit 1
$$;

-- For the app's first screen and the waitlist: are we live where the user is? Callable signed out.
create function public.market_at(p_lat double precision, p_lng double precision) returns jsonb
language sql stable security definer set search_path = public, extensions as $$
  select coalesce(
    (select jsonb_build_object('market_id', m.id, 'name', m.name, 'state_code', m.state_code, 'status', m.status)
       from public.markets m
      where m.id = public._market_id_at(st_setsrid(st_makepoint(p_lng, p_lat), 4326)::geography)),
    jsonb_build_object('market_id', null, 'status', 'OUTSIDE_SERVICE_AREA'))
  where p_lat between -90 and 90 and p_lng between -180 and 180
$$;

-- Create a profile for every new auth user.
create function public._handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, full_name, first_name, phone)
  values (
    new.id,
    new.raw_user_meta_data ->> 'full_name',
    coalesce(new.raw_user_meta_data ->> 'first_name', split_part(new.raw_user_meta_data ->> 'full_name', ' ', 1)),
    new.phone
  )
  on conflict (id) do nothing;
  return new;
end $$;

create trigger on_auth_user_created after insert on auth.users
  for each row execute function public._handle_new_user();

-- ---------------------------------------------------------------------------------------------
-- Pricing. Mirrors src/core/pricing.ts.
-- ---------------------------------------------------------------------------------------------

create function public.insurance_fee_cents(p_miles numeric, p_market text default null) returns integer
language sql stable security definer set search_path = public as $$
  select ceil(greatest(p_miles, 0) * (public._cfg(p_market)).insurance_rate_cents_per_mile - 0.000000001)::integer
$$;

-- Card processing on a charged total, half up (e.g. 2.9% + 30c). Platform-wide: Stripe's
-- rate does not vary by state.
create function public.processing_fee_cents(p_total_cents integer) returns integer
language sql stable security definer set search_path = public as $$
  select (round(p_total_cents::numeric * c.processing_fee_bps / 10000) + c.processing_fee_fixed_cents)::integer
    from public.platform_config c where c.id
$$;

-- Smallest total whose remainder after processing covers p_net_cents. total - fee(total)
-- never decreases as total grows, so step up from just below the analytic estimate.
create function public.gross_up_cents(p_net_cents integer) returns integer
language plpgsql stable security definer set search_path = public as $$
declare
  c public.platform_config := public._cfg();
  t integer;
begin
  t := greatest(p_net_cents,
                ((p_net_cents + c.processing_fee_fixed_cents)::bigint * 10000 / (10000 - c.processing_fee_bps))::integer - 2);
  while t - public.processing_fee_cents(t) < p_net_cents loop
    t := t + 1;
  end loop;
  return t;
end $$;

-- Card fees a driver bears on a tip: none by default (100% of tips go to the driver and the
-- platform absorbs processing). A pre-tip rides on the fare's charge (percentage only); a
-- post-ride tip is its own charge (percentage + fixed).
create function public._tip_fee_cents(p_tip_cents integer, p_separate_charge boolean, p_market text default null)
returns integer
language sql stable security definer set search_path = public as $$
  select case when p_tip_cents <= 0 or not c.tip_driver_pays_processing then 0
              else least(p_tip_cents, round(p_tip_cents::numeric * c.processing_fee_bps / 10000)::integer
                                      + case when p_separate_charge then c.processing_fee_fixed_cents else 0 end) end
    from public._cfg(p_market) c
$$;

create function public.driver_floor_pay_cents(p_miles numeric, p_market text default null) returns integer
language plpgsql stable security definer set search_path = public as $$
declare c public.platform_config := public._cfg(p_market);
begin
  if p_miles is null or p_miles < 0 then perform public._fail('INVALID_MILES'); end if;
  return greatest(c.driver_min_cents, ceil(p_miles * c.driver_min_per_mile_cents - 0.000000001)::integer);
end $$;

create function public.min_bid_floor_cents(p_est_miles numeric, p_market text default null) returns integer
language sql stable security definer set search_path = public as $$
  select public.gross_up_cents(public.driver_floor_pay_cents(p_est_miles, p_market)
                               + public.insurance_fee_cents(p_est_miles, p_market)
                               + (public._cfg(p_market)).platform_profit_cents)
$$;

create function public.suggested_bid_cents(p_est_miles numeric, p_market text default null) returns integer
language sql stable security definer set search_path = public as $$
  select public.gross_up_cents(
           greatest(public.driver_floor_pay_cents(p_est_miles, p_market) + c.suggested_min_bump_cents,
                    ceil(p_est_miles * c.driver_suggested_per_mile_cents - 0.000000001)::integer)
           + public.insurance_fee_cents(p_est_miles, p_market) + c.platform_profit_cents)
    from public._cfg(p_market) c
$$;

-- Where a fare goes; shown to riders ("driver keeps $X of your $Y") and drivers.
create function public.fare_breakdown(p_fare_cents integer, p_billable_miles numeric, p_market text default null)
returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'fare_cents', p_fare_cents,
    'processing_fee_cents', public.processing_fee_cents(p_fare_cents),
    'insurance_fee_cents', public.insurance_fee_cents(p_billable_miles, p_market),
    'platform_profit_cents', c.platform_profit_cents,
    'driver_net_cents', greatest(0, p_fare_cents - public.processing_fee_cents(p_fare_cents)
                                     - public.insurance_fee_cents(p_billable_miles, p_market) - c.platform_profit_cents))
    from public._cfg(p_market) c
$$;

-- ---------------------------------------------------------------------------------------------
-- Driver compliance gate
-- ---------------------------------------------------------------------------------------------

-- Requirements for APPROVED status, evaluated against a driver_profiles row (works in BEFORE triggers).
create function public._approval_issues(d public.driver_profiles) returns text[]
language plpgsql stable set search_path = public as $$
declare
  c public.platform_config := public._cfg(d.home_market_id);   -- rules of the driver's market
  issues text[] := '{}';
begin
  if not d.license_verified then issues := array_append(issues, 'LICENSE_NOT_VERIFIED'); end if;
  if d.license_expires_on is null or d.license_expires_on < current_date then
    issues := array_append(issues, 'LICENSE_EXPIRED'); end if;
  if c.require_personal_insurance then
    if not d.personal_insurance_verified then issues := array_append(issues, 'PERSONAL_INSURANCE_NOT_VERIFIED'); end if;
    if d.personal_insurance_expires_on is null or d.personal_insurance_expires_on < current_date then
      issues := array_append(issues, 'PERSONAL_INSURANCE_EXPIRED'); end if;
  end if;
  if c.require_identity_verification and not d.identity_verified then
    issues := array_append(issues, 'IDENTITY_NOT_VERIFIED'); end if;
  if d.background_check_status <> 'CLEAR' then issues := array_append(issues, 'BACKGROUND_CHECK_NOT_CLEAR'); end if;
  if d.drug_policy_acknowledged_at is null or d.drug_policy_version is distinct from c.drug_policy_version then
    issues := array_append(issues, 'DRUG_POLICY_NOT_ACKNOWLEDGED'); end if;
  if not d.payouts_enabled then issues := array_append(issues, 'PAYOUTS_NOT_ENABLED'); end if;
  if not exists (select 1 from public.vehicles v where v.driver_id = d.user_id and public._vehicle_ok(v)) then
    issues := array_append(issues, 'NO_ELIGIBLE_VEHICLE'); end if;
  return issues;
end $$;

create function public._vehicle_ok(v public.vehicles) returns boolean
language sql stable as $$
  select v.is_active
     and v.registration_verified and v.registration_expires_on >= current_date
     and v.inspection_verified and v.inspection_expires_on >= current_date
$$;

-- Auto-approve a PENDING driver once every requirement is met. SUSPENDED/REJECTED are manual.
create function public._driver_status_trigger() returns trigger
language plpgsql security definer set search_path = public, extensions as $$
begin
  new.updated_at := now();
  if new.status = 'PENDING' and cardinality(public._approval_issues(new)) = 0 then
    new.status := 'APPROVED';
    new.approved_at := now();
  end if;
  return new;
end $$;

create trigger driver_profiles_status before insert or update on public.driver_profiles
  for each row execute function public._driver_status_trigger();

-- Vehicle verification changes can complete a driver's approval.
create function public._vehicle_changed() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update public.driver_profiles set updated_at = now() where user_id = new.driver_id;
  return new;
end $$;

create trigger vehicles_recheck_driver after insert or update on public.vehicles
  for each row execute function public._vehicle_changed();

create function public.has_active_subscription(p_user uuid, p_audience public.subscription_audience)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.subscriptions s join public.subscription_plans p on p.id = s.plan_id
    where s.user_id = p_user and p.audience = p_audience
      and s.status in ('active', 'trialing')
      and (s.current_period_end is null or s.current_period_end > now())
  )
$$;

-- Everything stopping a driver from going online right now (empty array = clear to go).
-- Re-checks expiries every time, so an APPROVED driver with a lapsed policy is still blocked.
create function public._online_blockers(p_driver uuid) returns text[]
language plpgsql stable security definer set search_path = public as $$
declare
  d public.driver_profiles;
  issues text[];
begin
  select * into d from public.driver_profiles where user_id = p_driver;
  if not found then return array['NOT_A_DRIVER']; end if;
  issues := public._approval_issues(d);
  if d.status <> 'APPROVED' then issues := array['DRIVER_' || d.status::text] || issues; end if;
  if not exists (select 1 from public.markets m where m.id = d.home_market_id and m.status = 'LIVE') then
    issues := array_append(issues, 'MARKET_NOT_LIVE');
  end if;
  if (public._cfg(d.home_market_id)).driver_subscription_required
     and not public.has_active_subscription(p_driver, 'DRIVER') then
    issues := array_append(issues, 'SUBSCRIPTION_REQUIRED');
  end if;
  return issues;
end $$;

create function public.my_online_blockers() returns text[]
language sql stable security definer set search_path = public as $$
  select public._online_blockers(public._uid())
$$;

-- Drivers in waitlist states may sign up and upload documents ahead of launch; they can't
-- pay for screening or go online until their market is LIVE. The home market can be changed
-- (e.g. after moving) only by support, since approval depends on that state's rules.
create function public.become_driver(p_home_market text) returns void
language plpgsql security definer set search_path = public as $$
declare v_uid uuid := public._uid();
begin
  if not exists (select 1 from public.markets where id = p_home_market and status <> 'DISABLED') then
    perform public._fail('UNKNOWN_MARKET');
  end if;
  insert into public.driver_profiles (user_id, home_market_id) values (v_uid, p_home_market) on conflict do nothing;
  insert into public.driver_locations (driver_id) values (v_uid) on conflict do nothing;
end $$;

create function public.acknowledge_drug_policy() returns void
language plpgsql security definer set search_path = public as $$
declare v_uid uuid := public._uid();
begin
  update public.driver_profiles
     set drug_policy_acknowledged_at = now(), drug_policy_version = (public._cfg(home_market_id)).drug_policy_version
   where user_id = v_uid;
  if not found then perform public._fail('NOT_A_DRIVER'); end if;
end $$;

create function public.register_vehicle(
  p_make text, p_model text, p_year smallint, p_color text, p_plate text,
  p_plate_state text default 'IN', p_vin text default null, p_seats smallint default 4
) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_uid uuid := public._uid(); v_id uuid;
begin
  if not exists (select 1 from public.driver_profiles where user_id = v_uid) then
    perform public._fail('NOT_A_DRIVER'); end if;
  insert into public.vehicles (driver_id, make, model, year, color, plate, plate_state, vin, seats)
  values (v_uid, trim(p_make), trim(p_model), p_year, trim(p_color),
          upper(regexp_replace(p_plate, '\s', '', 'g')), upper(p_plate_state), upper(p_vin), p_seats)
  returning id into v_id;
  return v_id;
end $$;

-- ---------------------------------------------------------------------------------------------
-- Mileage. Mirrors src/core/mileage.ts: drop fixes with accuracy > 50 m, drop segments implying
-- > 53.6 m/s (~120 mph) without moving the anchor, attribute each segment to the period (and
-- trip) of its earlier point. Spherical distance to match the TypeScript haversine.
-- ---------------------------------------------------------------------------------------------

create function public._session_segments(p_session uuid)
returns table (period smallint, trip_id uuid, meters double precision)
language plpgsql stable set search_path = public, extensions as $$
declare
  r record;
  prev record;
  have_prev boolean := false;
  dt double precision;
  m double precision;
begin
  for r in
    select b.period as p, b.trip_id as t, b.location as loc, b.recorded_at as at
      from public.gps_breadcrumbs b
     where b.session_id = p_session and coalesce(b.accuracy_m, 0) <= 50
     order by b.recorded_at, b.id
  loop
    if not have_prev then prev := r; have_prev := true; continue; end if;
    dt := extract(epoch from r.at - prev.at);
    if dt <= 0 then continue; end if;
    m := st_distance(prev.loc, r.loc, false);
    if m / dt > 53.6 then continue; end if;
    period := prev.p; trip_id := prev.t; meters := m;
    return next;
    prev := r;
  end loop;
end $$;

create function public._miles(p_session uuid, p_period smallint, p_trip uuid) returns numeric
language sql stable set search_path = public as $$
  select round(coalesce(sum(s.meters), 0)::numeric / 1609.344, 3)
    from public._session_segments(p_session) s
   where s.period = p_period and s.trip_id is not distinct from p_trip
$$;

-- ---------------------------------------------------------------------------------------------
-- Online / offline (Period 1)
-- ---------------------------------------------------------------------------------------------

create function public._end_session(p_session uuid, p_reason text, p_ended_at timestamptz default now())
returns void
language plpgsql security definer set search_path = public as $$
declare s public.driver_sessions; v_miles numeric; v_market text;
begin
  select * into s from public.driver_sessions where id = p_session for update;
  if not found or s.ended_at is not null then return; end if;
  select home_market_id into v_market from public.driver_profiles where user_id = s.driver_id;
  v_miles := public._miles(p_session, 1::smallint, null);
  update public.driver_sessions
     set ended_at = greatest(p_ended_at, s.started_at), end_reason = p_reason, period1_miles = v_miles
   where id = p_session;
  insert into public.tnc_period_ledger (market_id, driver_id, session_id, period, started_at, ended_at, miles, insurance_fee_cents)
  values (v_market, s.driver_id, s.id, 1, s.started_at, greatest(p_ended_at, s.started_at), v_miles,
          public.insurance_fee_cents(v_miles, v_market));
  update public.driver_locations set is_online = false, updated_at = now() where driver_id = s.driver_id;
end $$;

create function public.go_online(p_vehicle_id uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := public._uid();
  v_blockers text[] := public._online_blockers(v_uid);
  v_session uuid;
begin
  if cardinality(v_blockers) > 0 then
    perform public._fail('NOT_ELIGIBLE', array_to_string(v_blockers, ','));
  end if;
  if not exists (select 1 from public.vehicles v where v.id = p_vehicle_id and v.driver_id = v_uid and public._vehicle_ok(v)) then
    perform public._fail('VEHICLE_NOT_ELIGIBLE');
  end if;
  select id into v_session from public.driver_sessions where driver_id = v_uid and ended_at is null;
  if v_session is not null then return v_session; end if;   -- idempotent
  insert into public.driver_sessions (driver_id, vehicle_id) values (v_uid, p_vehicle_id) returning id into v_session;
  insert into public.driver_locations (driver_id, is_online) values (v_uid, true)
    on conflict (driver_id) do update set is_online = true, updated_at = now();
  return v_session;
end $$;

create function public.go_offline() returns void
language plpgsql security definer set search_path = public as $$
declare v_uid uuid := public._uid(); v_session uuid;
begin
  if exists (select 1 from public.trips where driver_id = v_uid and status in ('ACCEPTED', 'ARRIVED_AT_PICKUP', 'IN_PROGRESS')) then
    perform public._fail('ACTIVE_TRIP');
  end if;
  select id into v_session from public.driver_sessions where driver_id = v_uid and ended_at is null;
  if v_session is not null then perform public._end_session(v_session, 'DRIVER'); end if;
end $$;

-- For pg_cron: close sessions whose app stopped reporting (killed app, dead phone).
create function public.close_stale_sessions(p_idle interval default interval '10 minutes') returns integer
language plpgsql security definer set search_path = public as $$
declare s record; n integer := 0;
begin
  for s in
    select ds.id, coalesce(max(b.recorded_at), ds.started_at) as last_seen
      from public.driver_sessions ds
      left join public.gps_breadcrumbs b on b.session_id = ds.id
     where ds.ended_at is null
       and not exists (select 1 from public.trips t where t.session_id = ds.id
                        and t.status in ('ACCEPTED', 'ARRIVED_AT_PICKUP', 'IN_PROGRESS'))
     group by ds.id, ds.started_at
    having coalesce(max(b.recorded_at), ds.started_at) < now() - p_idle
  loop
    perform public._end_session(s.id, 'STALE', s.last_seen);
    n := n + 1;
  end loop;
  return n;
end $$;

-- ---------------------------------------------------------------------------------------------
-- Location ingest. The server decides each point's period from trip timestamps, so a modified
-- client cannot shift miles between insurance tiers.
-- p_points: [{lat, lng, heading?, speed?, accuracy?, recorded_at}] (max 200 per call)
-- ---------------------------------------------------------------------------------------------

create function public.ingest_location(p_points jsonb) returns smallint
language plpgsql security definer set search_path = public, extensions as $$
declare
  v_uid uuid := public._uid();
  s public.driver_sessions;
  t public.trips;
  latest record;
begin
  if jsonb_typeof(p_points) <> 'array' or jsonb_array_length(p_points) = 0 or jsonb_array_length(p_points) > 200 then
    perform public._fail('INVALID_POINTS');
  end if;
  select * into s from public.driver_sessions where driver_id = v_uid and ended_at is null;
  if not found then perform public._fail('NOT_ONLINE'); end if;
  select * into t from public.trips
   where driver_id = v_uid and status in ('ACCEPTED', 'ARRIVED_AT_PICKUP', 'IN_PROGRESS');

  insert into public.gps_breadcrumbs (driver_id, session_id, trip_id, period, location, heading, speed_mps, accuracy_m, recorded_at)
  select v_uid, s.id,
         case when t.id is not null and x.recorded_at >= t.accepted_at then t.id end,
         case when t.id is null or x.recorded_at < t.accepted_at then 1
              when t.picked_up_at is not null and x.recorded_at >= t.picked_up_at then 3
              else 2 end,
         st_setsrid(st_makepoint(x.lng, x.lat), 4326)::geography,
         x.heading, x.speed, x.accuracy, x.recorded_at
    from jsonb_to_recordset(p_points) as x(lat double precision, lng double precision, heading real,
                                           speed real, accuracy real, recorded_at timestamptz)
   where x.lat between -90 and 90 and x.lng between -180 and 180
     and x.recorded_at between greatest(s.started_at, now() - interval '15 minutes') and now() + interval '1 minute';

  select x.lat, x.lng, x.heading, x.speed, x.accuracy, x.recorded_at into latest
    from jsonb_to_recordset(p_points) as x(lat double precision, lng double precision, heading real,
                                           speed real, accuracy real, recorded_at timestamptz)
   where x.lat between -90 and 90 and x.lng between -180 and 180
     and coalesce(x.accuracy, 0) <= 50          -- same accuracy bar as mileage
     and x.recorded_at between greatest(s.started_at, now() - interval '15 minutes') and now() + interval '1 minute'
   order by x.recorded_at desc limit 1;
  if latest.lat is not null then
    update public.driver_locations
       set location = st_setsrid(st_makepoint(latest.lng, latest.lat), 4326)::geography,
           heading = latest.heading, speed_mps = latest.speed, accuracy_m = latest.accuracy,
           is_online = true, updated_at = now()
     where driver_id = v_uid;
  end if;

  return case when t.id is null then 1 when t.status = 'IN_PROGRESS' then 3 else 2 end;
end $$;

-- ---------------------------------------------------------------------------------------------
-- Ride requests (rider side) and the bid board (driver side)
-- ---------------------------------------------------------------------------------------------

-- Notify drivers that the board changed. Payload carries no location; drivers re-fetch via RPC.
create function public._notify_board(p_request uuid, p_status text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if to_regprocedure('realtime.send(jsonb,text,text,boolean)') is not null then
    execute 'select realtime.send($1, $2, $3, $4)'
      using jsonb_build_object('request_id', p_request, 'status', p_status), 'board_changed', 'ride-board', false;
  end if;
end $$;

create function public.create_ride_request(
  p_pickup_lat double precision, p_pickup_lng double precision, p_pickup_address text, p_pickup_area text,
  p_dropoff_lat double precision, p_dropoff_lng double precision, p_dropoff_address text, p_dropoff_area text,
  p_est_miles numeric, p_est_minutes integer, p_bid_cents integer,
  p_seats smallint default 1, p_note text default null
) returns uuid
language plpgsql security definer set search_path = public, extensions as $$
declare
  v_uid uuid := public._uid();
  v_pickup geography := st_setsrid(st_makepoint(p_pickup_lng, p_pickup_lat), 4326)::geography;
  v_dropoff geography := st_setsrid(st_makepoint(p_dropoff_lng, p_dropoff_lat), 4326)::geography;
  v_straight_miles numeric;
  v_market text := public._market_id_at(v_pickup);
  v_floor integer;
  v_id uuid;
begin
  if v_market is null then perform public._fail('OUTSIDE_SERVICE_AREA'); end if;
  if not exists (select 1 from public.markets where id = v_market and status = 'LIVE') then
    perform public._fail('MARKET_NOT_LIVE', v_market);
  end if;
  if exists (select 1 from public.trips where rider_id = v_uid and status in ('ACCEPTED', 'ARRIVED_AT_PICKUP', 'IN_PROGRESS')) then
    perform public._fail('ACTIVE_TRIP');
  end if;
  update public.ride_requests set status = 'EXPIRED' where rider_id = v_uid and status = 'OPEN' and expires_at <= now();
  if exists (select 1 from public.ride_requests where rider_id = v_uid and status = 'OPEN') then
    perform public._fail('REQUEST_ALREADY_OPEN');
  end if;

  -- A route can't be shorter than the straight line, so this bounds how far a tampered
  -- client can understate miles to lower the floor.
  v_straight_miles := (st_distance(v_pickup, v_dropoff, false) / 1609.344)::numeric;
  if p_est_miles is null or p_est_miles < v_straight_miles * 0.98 then
    perform public._fail('EST_MILES_TOO_LOW');
  end if;
  if p_est_minutes is null or p_est_minutes <= 0 then perform public._fail('INVALID_ETA'); end if;

  v_floor := public.min_bid_floor_cents(p_est_miles, v_market);
  if p_bid_cents is null or p_bid_cents < v_floor then
    perform public._fail('BID_BELOW_FLOOR', v_floor::text);
  end if;

  insert into public.ride_requests (rider_id, market_id, pickup, pickup_address, pickup_area, dropoff, dropoff_address, dropoff_area,
                                    est_miles, est_minutes, bid_cents, floor_cents, seats, rider_note, expires_at)
  values (v_uid, v_market, v_pickup, p_pickup_address, p_pickup_area, v_dropoff, p_dropoff_address, p_dropoff_area,
          round(p_est_miles, 2), p_est_minutes, p_bid_cents, v_floor, coalesce(p_seats, 1), p_note,
          now() + make_interval(mins => (public._cfg(v_market)).ride_request_ttl_minutes))
  returning id into v_id;
  perform public._notify_board(v_id, 'OPEN');
  return v_id;
end $$;

create function public.cancel_ride_request(p_request_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  update public.ride_requests set status = 'CANCELLED'
   where id = p_request_id and rider_id = public._uid() and status = 'OPEN';
  if not found then perform public._fail('REQUEST_NOT_OPEN'); end if;
  perform public._notify_board(p_request_id, 'CANCELLED');
end $$;

-- Raise the offer on a request nobody has picked up. Allowed bid_raise_after_minutes after
-- posting (or the last raise); an expired request is revived. Re-notifies drivers.
create function public.raise_ride_request(p_request_id uuid, p_new_bid_cents integer) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := public._uid();
  r public.ride_requests;
  c public.platform_config;
  v_wait interval;
begin
  select * into r from public.ride_requests where id = p_request_id and rider_id = v_uid for update;
  if not found then perform public._fail('REQUEST_NOT_OPEN'); end if;
  c := public._cfg(r.market_id);
  -- Expiry is lazy, so an old request may still say OPEN: judge by time, not just status.
  if r.status not in ('OPEN', 'EXPIRED')
     or r.expires_at <= now() - make_interval(mins => c.request_revive_window_minutes) then
    perform public._fail('REQUEST_NOT_OPEN');
  end if;
  v_wait := coalesce(r.bid_raised_at, r.created_at) + make_interval(mins => c.bid_raise_after_minutes) - now();
  if v_wait > interval '0' and r.expires_at > now() then
    perform public._fail('RAISE_TOO_EARLY', ceil(extract(epoch from v_wait))::text);
  end if;
  if p_new_bid_cents is null or p_new_bid_cents < r.bid_cents + c.bid_raise_min_step_cents then
    perform public._fail('RAISE_TOO_SMALL', (r.bid_cents + c.bid_raise_min_step_cents)::text);
  end if;
  if p_new_bid_cents > c.max_bid_cents then perform public._fail('BID_TOO_HIGH', c.max_bid_cents::text); end if;
  if (r.status = 'EXPIRED' or r.expires_at <= now()) and exists (select 1 from public.ride_requests
                                       where rider_id = v_uid and status = 'OPEN' and id <> r.id) then
    perform public._fail('REQUEST_ALREADY_OPEN');
  end if;

  update public.ride_requests
     set bid_cents = p_new_bid_cents, original_bid_cents = coalesce(original_bid_cents, bid_cents),
         bid_raised_at = now(), raise_count = raise_count + 1, status = 'OPEN',
         expires_at = now() + make_interval(mins => c.ride_request_ttl_minutes)
   where id = r.id;
  perform public._notify_board(r.id, 'OPEN');
  return jsonb_build_object('bid_cents', p_new_bid_cents, 'was_cents', r.bid_cents,
                            'expires_at', now() + make_interval(mins => c.ride_request_ttl_minutes));
end $$;

-- Pre-tip: shown to drivers on the board alongside the offer. Changeable while the request is open.
create function public.set_request_tip(p_request_id uuid, p_tip_cents integer) returns void
language plpgsql security definer set search_path = public as $$
declare r public.ride_requests;
begin
  select * into r from public.ride_requests
   where id = p_request_id and rider_id = public._uid() and status = 'OPEN' and expires_at > now() for update;
  if not found then perform public._fail('REQUEST_NOT_OPEN'); end if;
  if p_tip_cents is null or p_tip_cents < 0 or p_tip_cents > (public._cfg(r.market_id)).max_tip_cents then
    perform public._fail('INVALID_TIP', (public._cfg(r.market_id)).max_tip_cents::text);
  end if;
  update public.ride_requests set tip_cents = p_tip_cents where id = r.id;
  perform public._notify_board(r.id, 'OPEN');
end $$;

-- Tip after the ride (once). Charged to the rider's saved card by the payment worker.
create function public.tip_trip(p_trip_id uuid, p_tip_cents integer) returns void
language plpgsql security definer set search_path = public as $$
declare
  t public.trips;
  c public.platform_config;
begin
  select * into t from public.trips where id = p_trip_id and rider_id = public._uid() for update;
  if not found then perform public._fail('TRIP_NOT_FOUND'); end if;
  if t.status <> 'COMPLETED' then perform public._fail('TRIP_NOT_COMPLETED'); end if;
  c := public._cfg(t.market_id);
  if t.post_tip_at is not null then perform public._fail('TIP_ALREADY_SENT'); end if;
  if t.completed_at < now() - make_interval(days => c.tip_window_days) then perform public._fail('TIP_WINDOW_CLOSED'); end if;
  if p_tip_cents is null or p_tip_cents < c.post_trip_tip_min_cents or p_tip_cents > c.max_tip_cents then
    perform public._fail('INVALID_TIP', c.post_trip_tip_min_cents::text || '-' || c.max_tip_cents::text);
  end if;
  update public.trips
     set post_tip_cents = p_tip_cents, post_tip_at = now(), post_tip_status = 'PENDING',
         post_tip_fee_cents = public._tip_fee_cents(p_tip_cents, true, t.market_id)
   where id = t.id;
  insert into public.payment_jobs (action, trip_id) values ('TIP', t.id);
end $$;

-- The driver's bid board. Approved drivers browse every open request in their home market
-- within the browse radius and can accept only those within the accept radius (both radii
-- can be widened per market for rural states).
--   * Online: distance is measured from the server-held GPS position.
--   * Offline ("browse mode"): the app may pass the phone's position. It is used only to sort
--     and label the board and never unlocks Accept, so spoofing it gains nothing. Browsing
--     offline keeps repositioning drives out of Period 1 (confirm with counsel).
-- Riders' privacy: the board shows only the neighborhood (rider-entered area name and pickup
-- rounded to ~1 km). The street address and exact pin are released only to the accepting
-- driver (ride_requests RLS + get_waybill).
create function public.ride_board(p_lat double precision default null, p_lng double precision default null)
returns table (
  request_id uuid, pickup_area text, dropoff_area text,
  approx_pickup_lat double precision, approx_pickup_lng double precision,
  est_miles numeric, est_minutes integer, bid_cents integer, tip_cents integer, raised_from_cents integer,
  pickup_miles numeric, est_driver_net_cents integer, cents_per_mile numeric,
  can_accept boolean, miles_to_unlock numeric,
  seats smallint, rider_rating numeric, expires_at timestamptz
)
language plpgsql stable security definer set search_path = public, extensions as $$
declare
  v_uid uuid := public._uid();
  v_market text := (select home_market_id from public.driver_profiles where user_id = v_uid);
  c public.platform_config := public._cfg(v_market);
  v_loc geography;
  v_online boolean;
  v_blockers text[] := public._online_blockers(v_uid);
begin
  -- Browsing needs an approved driver; subscription/payout gaps only block going online.
  if exists (select 1 from unnest(v_blockers) b where b like 'DRIVER\_%' or b = 'NOT_A_DRIVER') then
    perform public._fail('NOT_ELIGIBLE', array_to_string(v_blockers, ','));
  end if;
  v_online := exists (select 1 from public.driver_sessions s where s.driver_id = v_uid and s.ended_at is null);
  if v_online then
    select dl.location into v_loc from public.driver_locations dl
     where dl.driver_id = v_uid and dl.updated_at > now() - interval '2 minutes';
  elsif p_lat between -90 and 90 and p_lng between -180 and 180 then
    v_loc := st_setsrid(st_makepoint(p_lng, p_lat), 4326)::geography;
  end if;
  if v_loc is null then return; end if;

  return query
  with board as (
    select r.*, (st_distance(r.pickup, v_loc, false) / 1609.344)::numeric as pick_mi
      from public.ride_requests r
     where r.status = 'OPEN' and r.expires_at > now() and r.rider_id <> v_uid
       and r.market_id = v_market
       and not exists (select 1 from public.trips tr where tr.request_id = r.id and tr.driver_id = v_uid)
       and st_dwithin(r.pickup, v_loc, c.browse_radius_miles * 1609.344)
  )
  select b.id, b.pickup_area, b.dropoff_area,
         round(st_y(b.pickup::geometry)::numeric, 2)::double precision,
         round(st_x(b.pickup::geometry)::numeric, 2)::double precision,
         b.est_miles, b.est_minutes, b.bid_cents, b.tip_cents, b.original_bid_cents,
         round(b.pick_mi, 1),
         -- Net includes a pre-tip: that is what the driver actually takes home.
         ((public.fare_breakdown(b.bid_cents, b.est_miles + b.pick_mi, v_market) ->> 'driver_net_cents')::integer
            + b.tip_cents - public._tip_fee_cents(b.tip_cents, false, v_market)),
         round(((public.fare_breakdown(b.bid_cents, b.est_miles + b.pick_mi, v_market) ->> 'driver_net_cents')::numeric
                + b.tip_cents - public._tip_fee_cents(b.tip_cents, false, v_market))
               / 100 / nullif(b.est_miles + b.pick_mi, 0), 2),
         v_online and cardinality(v_blockers) = 0 and b.pick_mi <= c.accept_radius_miles,
         round(greatest(0, b.pick_mi - c.accept_radius_miles), 1),
         b.seats, p.rider_rating_avg, b.expires_at
    from board b
    join public.profiles p on p.id = b.rider_id
   order by (b.pick_mi <= c.accept_radius_miles) desc, b.pick_mi
   limit 100;
end $$;

-- Atomic accept: exactly one driver can win a request. Starts Period 2.
create function public.accept_ride_request(p_request_id uuid) returns uuid
language plpgsql security definer set search_path = public, extensions as $$
declare
  v_uid uuid := public._uid();
  s public.driver_sessions;
  r public.ride_requests;
  v_market text := (select home_market_id from public.driver_profiles where user_id = v_uid);
  c public.platform_config := public._cfg(v_market);
  v_trip uuid;
  v_pickup_m double precision;
  v_req_market text;
begin
  if cardinality(public._online_blockers(v_uid)) > 0 then perform public._fail('NOT_ELIGIBLE'); end if;
  select * into s from public.driver_sessions where driver_id = v_uid and ended_at is null;
  if not found then perform public._fail('NOT_ONLINE'); end if;
  if exists (select 1 from public.trips where driver_id = v_uid and status in ('ACCEPTED', 'ARRIVED_AT_PICKUP', 'IN_PROGRESS')) then
    perform public._fail('ACTIVE_TRIP');
  end if;

  -- Accept radius is enforced here against the server-held position, not by the app.
  select rr.market_id into v_req_market from public.ride_requests rr where rr.id = p_request_id;
  if v_req_market is distinct from v_market then perform public._fail('REQUEST_UNAVAILABLE'); end if;
  select st_distance(dl.location, rr.pickup, false) into v_pickup_m
    from public.driver_locations dl, public.ride_requests rr
   where dl.driver_id = v_uid and rr.id = p_request_id and dl.updated_at > now() - interval '2 minutes';
  if v_pickup_m is null then perform public._fail('LOCATION_STALE'); end if;
  if v_pickup_m > c.accept_radius_miles * 1609.344 then
    perform public._fail('OUTSIDE_ACCEPT_RADIUS', round((v_pickup_m / 1609.344)::numeric, 1)::text);
  end if;

  -- A driver who backed out of this request (or was auto-cancelled) can't grab it again.
  if exists (select 1 from public.trips where request_id = p_request_id and driver_id = v_uid) then
    perform public._fail('REQUEST_UNAVAILABLE');
  end if;
  update public.ride_requests
     set status = 'ACCEPTED'
   where id = p_request_id and status = 'OPEN' and expires_at > now() and rider_id <> v_uid
  returning * into r;
  if not found then perform public._fail('REQUEST_UNAVAILABLE'); end if;

  insert into public.trips (request_id, market_id, rider_id, driver_id, vehicle_id, session_id, fare_cents,
                            platform_profit_cents, processing_fee_cents, accept_pickup_m, tip_cents)
  values (r.id, r.market_id, r.rider_id, v_uid, s.vehicle_id, s.id, r.bid_cents,
          c.platform_profit_cents, public.processing_fee_cents(r.bid_cents), v_pickup_m, r.tip_cents)
  returning id into v_trip;

  insert into public.trip_secrets (trip_id, pickup_pin)
  values (v_trip, lpad(((('x' || encode(extensions.gen_random_bytes(4), 'hex'))::bit(32)::bigint) % 10000)::text, 4, '0'));

  update public.bids set status = case when driver_id = v_uid then 'ACCEPTED'::public.bid_status else 'EXPIRED'::public.bid_status end
   where request_id = r.id and status = 'PENDING';

  perform public._notify_board(r.id, 'ACCEPTED');
  return v_trip;
end $$;

-- ---------------------------------------------------------------------------------------------
-- Trip state machine. Mirrors src/core/tripMachine.ts.
--   ACCEPTED -> ARRIVED_AT_PICKUP -> IN_PROGRESS -> COMPLETED   (driver only)
--   ACCEPTED | ARRIVED_AT_PICKUP -> CANCELLED                    (driver or rider, via cancel_trip)
-- ---------------------------------------------------------------------------------------------

-- Close the Period 2/3 ledger for a finished trip and settle fees.
create function public._close_trip(p_trip uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  t public.trips;
  r public.ride_requests;
  v_p2 numeric; v_p3 numeric; v_fee integer; v_end timestamptz;
begin
  select * into t from public.trips where id = p_trip for update;
  v_p2 := public._miles(t.session_id, 2::smallint, t.id);
  v_p3 := case when t.picked_up_at is null then 0 else public._miles(t.session_id, 3::smallint, t.id) end;
  v_fee := public.insurance_fee_cents(v_p2 + v_p3, t.market_id);
  v_end := coalesce(t.completed_at, t.cancelled_at, now());

  insert into public.tnc_period_ledger (market_id, driver_id, session_id, trip_id, period, started_at, ended_at, miles, insurance_fee_cents)
  values (t.market_id, t.driver_id, t.session_id, t.id, 2, t.accepted_at, coalesce(t.picked_up_at, v_end), v_p2,
          public.insurance_fee_cents(v_p2, t.market_id));
  if t.picked_up_at is not null then
    insert into public.tnc_period_ledger (market_id, driver_id, session_id, trip_id, period, started_at, ended_at, miles, insurance_fee_cents)
    values (t.market_id, t.driver_id, t.session_id, t.id, 3, t.picked_up_at, v_end, v_p3,
            public.insurance_fee_cents(v_p3, t.market_id));
  end if;

  update public.trips
     set period2_miles = v_p2, period3_miles = v_p3, insurance_fee_cents = v_fee,
         driver_payout_cents = case
           when t.status = 'COMPLETED'
             then greatest(0, t.fare_cents - t.processing_fee_cents - v_fee - t.platform_profit_cents)
           -- Cancellation / no-show fees go to the driver, less card processing.
           when t.cancellation_fee_cents > 0
             then greatest(0, t.cancellation_fee_cents - public.processing_fee_cents(t.cancellation_fee_cents))
           else 0 end,
         payment_status = case
           when t.payment_status = 'AUTHORIZED' and (t.status = 'COMPLETED' or t.cancellation_fee_cents > 0)
             then 'CAPTURE_PENDING'::public.payment_status
           when t.payment_status = 'AUTHORIZED' then 'CANCELED'::public.payment_status
           else t.payment_status end
   where id = t.id;

  if t.status = 'COMPLETED' then
    select * into r from public.ride_requests where id = t.request_id;
    update public.trips set tip_fee_cents = public._tip_fee_cents(t.tip_cents, false, t.market_id) where id = t.id;
    insert into public.receipts (trip_id, rider_id, driver_id, total_cents, line_items)
    values (t.id, t.rider_id, t.driver_id, t.fare_cents + t.tip_cents, jsonb_build_object(
      'pickup_address', r.pickup_address,
      'dropoff_address', r.dropoff_address,
      'picked_up_at', t.picked_up_at,
      'dropped_off_at', t.completed_at,
      'duration_minutes', round(extract(epoch from t.completed_at - t.picked_up_at) / 60.0, 1),
      'trip_miles', v_p3,
      'items', jsonb_build_array(
        jsonb_build_object('label', 'Your offered fare', 'cents', t.fare_cents),
        jsonb_build_object('label', 'Driver earnings', 'cents',
                           greatest(0, t.fare_cents - t.processing_fee_cents - v_fee - t.platform_profit_cents)),
        jsonb_build_object('label', 'TNC commercial insurance (per mile)', 'cents', v_fee),
        jsonb_build_object('label', 'Card processing', 'cents', t.processing_fee_cents),
        jsonb_build_object('label', 'Booking fee', 'cents', t.platform_profit_cents)
      ) || case when t.tip_cents > 0
                then jsonb_build_array(jsonb_build_object('label', 'Tip for your driver', 'cents', t.tip_cents))
                else '[]'::jsonb end
    ));
  end if;

  if t.status = 'CANCELLED' and t.cancellation_fee_cents > 0 then
    select * into r from public.ride_requests where id = t.request_id;
    insert into public.receipts (trip_id, rider_id, driver_id, total_cents, line_items)
    values (t.id, t.rider_id, t.driver_id, t.cancellation_fee_cents, jsonb_build_object(
      'pickup_address', r.pickup_address,
      'cancelled_at', t.cancelled_at,
      'cancel_kind', t.cancel_kind,
      'items', jsonb_build_array(
        jsonb_build_object('label', case t.cancel_kind when 'RIDER_NO_SHOW' then 'No-show fee (paid to your driver)'
                                     else 'Late cancellation fee (paid to your driver)' end,
                           'cents', t.cancellation_fee_cents))
    ));
  end if;

  -- A driver suspended mid-trip goes offline as soon as the trip ends.
  if exists (select 1 from public.driver_profiles where user_id = t.driver_id and status <> 'APPROVED') then
    perform public._end_session(t.session_id, 'SUSPENDED');
  end if;
end $$;

-- Returns {"ok": true, "status": ...} or {"ok": false, "error": ...}. PIN failures return
-- rather than raise so the attempt counter is persisted.
create function public.advance_trip(p_trip_id uuid, p_to public.trip_status, p_pin text default null)
returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  v_uid uuid := public._uid();
  c public.platform_config;
  t public.trips;
  sec public.trip_secrets;
  v_dist double precision;
begin
  select * into t from public.trips where id = p_trip_id for update;
  if not found or t.driver_id <> v_uid then perform public._fail('TRIP_NOT_FOUND'); end if;
  c := public._cfg(t.market_id);

  if t.status = 'ACCEPTED' and p_to = 'ARRIVED_AT_PICKUP' then
    select st_distance(dl.location, r.pickup, false) into v_dist
      from public.driver_locations dl, public.ride_requests r
     where dl.driver_id = v_uid and r.id = t.request_id and dl.updated_at > now() - interval '2 minutes';
    if v_dist is null or v_dist > c.arrival_radius_m then
      return jsonb_build_object('ok', false, 'error', 'NOT_AT_PICKUP', 'meters_away', round(v_dist));
    end if;
    update public.trips set status = p_to, arrived_at = now() where id = t.id;

  elsif t.status = 'ARRIVED_AT_PICKUP' and p_to = 'IN_PROGRESS' then
    select * into sec from public.trip_secrets where trip_id = t.id for update;
    if sec.pin_attempts >= c.max_pickup_pin_attempts then
      return jsonb_build_object('ok', false, 'error', 'PIN_LOCKED');
    end if;
    if p_pin is distinct from sec.pickup_pin then
      update public.trip_secrets set pin_attempts = pin_attempts + 1 where trip_id = t.id;
      return jsonb_build_object('ok', false, 'error', 'PIN_INVALID',
                                'attempts_left', c.max_pickup_pin_attempts - sec.pin_attempts - 1);
    end if;
    update public.trips set status = p_to, picked_up_at = now() where id = t.id;   -- Period 3 starts

  elsif t.status = 'IN_PROGRESS' and p_to = 'COMPLETED' then
    update public.trips set status = p_to, completed_at = now() where id = t.id;
    perform public._close_trip(t.id);

  else
    perform public._fail('INVALID_TRANSITION', t.status::text || '->' || p_to::text);
  end if;

  return jsonb_build_object('ok', true, 'status', p_to);
end $$;

-- ---------------------------------------------------------------------------------------------
-- Cancellations, ghost-driver protection and no-shows
--   rider, within rider_free_cancel_seconds of accept          -> RIDER_FREE
--   rider, driver not heading to pickup (ghost)                -> GHOST_DRIVER, free
--   rider, otherwise                                           -> RIDER_LATE, rider_late_cancel_fee_cents
--   driver                                                     -> DRIVER, free, request re-posted
--   driver at pickup after no_show_wait_seconds (report_no_show) -> RIDER_NO_SHOW, no_show_fee_cents
--   cron, driver not heading to pickup for ghost_auto_cancel_seconds -> GHOST_AUTO, free, re-posted
-- Fees are charged only against an existing card hold and paid to the driver.
-- ---------------------------------------------------------------------------------------------

-- Is the driver heading to the pickup? Compares the driver's distance now with their distance
-- p_window ago (or at accept): they must have closed ghost_min_progress_m, or be within the
-- arrival radius. A stale position (app killed, GPS off) counts as not approaching.
create function public._driver_progress(p_trip uuid, p_window interval default null) returns jsonb
language plpgsql stable security definer set search_path = public, extensions as $$
declare
  t public.trips;
  c public.platform_config;
  v_pickup geography;
  v_now_m double precision;
  v_ref_m double precision;
  v_window interval;
begin
  select * into t from public.trips where id = p_trip;
  c := public._cfg(t.market_id);
  v_window := coalesce(p_window, make_interval(secs => c.ghost_check_after_seconds));
  if t.status <> 'ACCEPTED' then
    return jsonb_build_object('checkable', false, 'approaching', true);
  end if;
  if now() - t.accepted_at < v_window then
    return jsonb_build_object('checkable', false, 'approaching', true,
                              'seconds_until_check', ceil(extract(epoch from t.accepted_at + v_window - now())));
  end if;
  select pickup into v_pickup from public.ride_requests where id = t.request_id;
  select st_distance(dl.location, v_pickup, false) into v_now_m
    from public.driver_locations dl
   where dl.driver_id = t.driver_id and dl.updated_at > now() - interval '2 minutes';
  select st_distance(b.location, v_pickup, false) into v_ref_m
    from public.gps_breadcrumbs b
   where b.trip_id = t.id and b.recorded_at <= now() - v_window and coalesce(b.accuracy_m, 0) <= 50
   order by b.recorded_at desc limit 1;
  v_ref_m := coalesce(v_ref_m, t.accept_pickup_m);
  return jsonb_build_object(
    'checkable', true,
    'approaching', v_now_m is not null
                   and (v_now_m <= c.arrival_radius_m or v_now_m <= v_ref_m - c.ghost_min_progress_m),
    'location_fresh', v_now_m is not null,
    'meters_to_pickup', round(v_now_m),
    'meters_closed', round(v_ref_m - v_now_m));
end $$;

-- Shared by every cancellation path. Locks are the caller's job.
create function public._cancel_trip(t public.trips, p_by uuid, p_kind text, p_fee integer, p_reason text,
                                    p_repost boolean)
returns void
language plpgsql security definer set search_path = public as $$
declare v_fee integer := case when t.payment_status = 'AUTHORIZED' then greatest(0, coalesce(p_fee, 0)) else 0 end;
begin
  update public.trips
     set status = 'CANCELLED', cancelled_at = now(), cancelled_by = p_by, cancel_kind = p_kind,
         cancel_reason = left(p_reason, 500), cancellation_fee_cents = v_fee
   where id = t.id;
  perform public._close_trip(t.id);

  if p_kind in ('DRIVER', 'GHOST_DRIVER', 'GHOST_AUTO') then
    update public.driver_profiles
       set driver_cancel_count = driver_cancel_count + (p_kind = 'DRIVER')::int,
           ghost_cancel_count = ghost_cancel_count + (p_kind <> 'DRIVER')::int
     where user_id = t.driver_id;
  end if;

  if p_repost then
    -- Back on the board for other drivers, with at least a few minutes left.
    update public.ride_requests
       set status = 'OPEN', expires_at = greatest(expires_at, now() + interval '5 minutes')
     where id = t.request_id;
    perform public._notify_board(t.request_id, 'OPEN');
  else
    update public.ride_requests set status = 'CANCELLED' where id = t.request_id;
  end if;
end $$;

-- For the rider's trip screen: can I cancel for free right now, and if not, what would it cost?
create function public.trip_progress(p_trip_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_uid uuid := public._uid();
  t public.trips;
  c public.platform_config;
  p jsonb;
  v_free boolean;
  v_reason text;
begin
  select * into t from public.trips where id = p_trip_id;
  if not found or v_uid not in (t.rider_id, t.driver_id) then perform public._fail('TRIP_NOT_FOUND'); end if;
  c := public._cfg(t.market_id);
  p := public._driver_progress(t.id);
  if t.status = 'ACCEPTED' and now() - t.accepted_at < make_interval(secs => c.rider_free_cancel_seconds) then
    v_free := true; v_reason := 'GRACE_PERIOD';
  elsif t.status = 'ACCEPTED' and not (p ->> 'approaching')::boolean then
    v_free := true; v_reason := 'DRIVER_NOT_APPROACHING';
  else
    v_free := c.rider_late_cancel_fee_cents = 0 or t.payment_status <> 'AUTHORIZED';
    v_reason := case when v_free then 'NO_FEE' else 'LATE_CANCEL_FEE' end;
  end if;
  return p || jsonb_build_object(
    'status', t.status,
    'rider_free_cancel', v_free,
    'free_cancel_reason', v_reason,
    'rider_cancel_fee_cents', case when v_free then 0 else c.rider_late_cancel_fee_cents end,
    'no_show_fee_available_at', case when t.status = 'ARRIVED_AT_PICKUP'
                                     then t.arrived_at + make_interval(secs => c.no_show_wait_seconds) end);
end $$;

create function public.cancel_trip(p_trip_id uuid, p_reason text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := public._uid();
  t public.trips;
  c public.platform_config;
  v_kind text;
  v_fee integer := 0;
begin
  select * into t from public.trips where id = p_trip_id for update;
  if not found or v_uid not in (t.rider_id, t.driver_id) then perform public._fail('TRIP_NOT_FOUND'); end if;
  if t.status not in ('ACCEPTED', 'ARRIVED_AT_PICKUP') then
    perform public._fail('INVALID_TRANSITION', t.status::text || '->CANCELLED');
  end if;
  c := public._cfg(t.market_id);

  if v_uid = t.driver_id then
    v_kind := 'DRIVER';
  elsif t.status = 'ACCEPTED' and now() - t.accepted_at < make_interval(secs => c.rider_free_cancel_seconds) then
    v_kind := 'RIDER_FREE';
  elsif t.status = 'ACCEPTED' and not (public._driver_progress(t.id) ->> 'approaching')::boolean then
    v_kind := 'GHOST_DRIVER';
  else
    v_kind := 'RIDER_LATE';
    v_fee := c.rider_late_cancel_fee_cents;
  end if;

  perform public._cancel_trip(t, v_uid, v_kind, v_fee, p_reason, v_kind = 'DRIVER');
  select * into t from public.trips where id = t.id;
  return jsonb_build_object('cancel_kind', v_kind, 'fee_cents', t.cancellation_fee_cents);
end $$;

-- Driver waited at the pickup and the rider never came out.
create function public.report_no_show(p_trip_id uuid) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  v_uid uuid := public._uid();
  t public.trips;
  c public.platform_config;
  v_dist double precision;
begin
  select * into t from public.trips where id = p_trip_id for update;
  if not found or t.driver_id <> v_uid then perform public._fail('TRIP_NOT_FOUND'); end if;
  if t.status <> 'ARRIVED_AT_PICKUP' then perform public._fail('INVALID_TRANSITION', t.status::text || '->NO_SHOW'); end if;
  c := public._cfg(t.market_id);
  if now() - t.arrived_at < make_interval(secs => c.no_show_wait_seconds) then
    perform public._fail('NO_SHOW_TOO_EARLY',
                         ceil(extract(epoch from t.arrived_at + make_interval(secs => c.no_show_wait_seconds) - now()))::text);
  end if;
  -- Must still be waiting at the pickup, not driving off after tapping "arrived".
  select st_distance(dl.location, r.pickup, false) into v_dist
    from public.driver_locations dl, public.ride_requests r
   where dl.driver_id = v_uid and r.id = t.request_id and dl.updated_at > now() - interval '2 minutes';
  if v_dist is null or v_dist > c.arrival_radius_m then perform public._fail('NOT_AT_PICKUP'); end if;

  perform public._cancel_trip(t, v_uid, 'RIDER_NO_SHOW', c.no_show_fee_cents, 'Rider did not show', false);
  select * into t from public.trips where id = t.id;
  return jsonb_build_object('cancel_kind', 'RIDER_NO_SHOW', 'fee_cents', t.cancellation_fee_cents);
end $$;

-- For pg_cron (every minute): cancel trips whose driver hasn't headed to the pickup for
-- ghost_auto_cancel_seconds, free for the rider, and put the request back on the board.
create function public.cancel_ghost_trips() returns integer
language plpgsql security definer set search_path = public as $$
declare t public.trips; n integer := 0;
begin
  for t in
    select tr.* from public.trips tr
     where tr.status = 'ACCEPTED'
       and now() - tr.accepted_at >= make_interval(secs => (public._cfg(tr.market_id)).ghost_auto_cancel_seconds)
     for update skip locked
  loop
    if not (public._driver_progress(t.id, make_interval(secs => (public._cfg(t.market_id)).ghost_auto_cancel_seconds))
            ->> 'approaching')::boolean then
      perform public._cancel_trip(t, null, 'GHOST_AUTO', 0, 'Driver did not head to pickup', true);
      n := n + 1;
    end if;
  end loop;
  return n;
end $$;

-- ---------------------------------------------------------------------------------------------
-- Dashcam registration
-- ---------------------------------------------------------------------------------------------

create function public.register_dashcam(p_vehicle_id uuid, p_model text, p_records_audio boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  update public.vehicles
     set dashcam_model = nullif(trim(p_model), ''), dashcam_records_audio = coalesce(p_records_audio, false),
         dashcam_registered_at = case when nullif(trim(p_model), '') is null then null else now() end
   where id = p_vehicle_id and driver_id = public._uid();
  if not found then perform public._fail('VEHICLE_NOT_FOUND'); end if;
end $$;

-- ---------------------------------------------------------------------------------------------
-- Waybill (Indiana and most TNC states: shown in-app during the ride) and public trip sharing
-- ---------------------------------------------------------------------------------------------

create function public.get_waybill(p_trip_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_uid uuid := public._uid(); v jsonb;
begin
  select jsonb_build_object(
    'trip_id', t.id, 'status', t.status, 'accepted_at', t.accepted_at, 'picked_up_at', t.picked_up_at,
    'fare_cents', t.fare_cents,
    'pickup_address', r.pickup_address, 'dropoff_address', r.dropoff_address,
    'driver', jsonb_build_object('first_name', dp_p.first_name, 'photo_url', d.photo_url, 'rating', d.rating_avg),
    'vehicle', jsonb_build_object('make', v.make, 'model', v.model, 'year', v.year, 'color', v.color,
                                  'plate', v.plate, 'plate_state', v.plate_state),
    -- Riders are told up front when the car records, and whether audio is included.
    'dashcam', case when v.dashcam_registered_at is not null
                    then jsonb_build_object('model', v.dashcam_model, 'records_audio', v.dashcam_records_audio) end,
    'rider', jsonb_build_object('first_name', rp.first_name, 'rating', rp.rider_rating_avg)
  ) into v
  from public.trips t
  join public.ride_requests r on r.id = t.request_id
  join public.driver_profiles d on d.user_id = t.driver_id
  join public.profiles dp_p on dp_p.id = t.driver_id
  join public.profiles rp on rp.id = t.rider_id
  join public.vehicles v on v.id = t.vehicle_id
  where t.id = p_trip_id and v_uid in (t.rider_id, t.driver_id);
  if v is null then perform public._fail('TRIP_NOT_FOUND'); end if;
  return v;
end $$;

-- Callable without login (share link). Only exposes the trip while active or just finished.
create function public.get_shared_trip(p_share_token uuid) returns jsonb
language sql stable security definer set search_path = public, extensions as $$
  select jsonb_build_object(
    'status', t.status,
    'driver_first_name', dp.first_name,
    'vehicle', concat_ws(' ', v.color, v.make, v.model),
    'plate', v.plate,
    'pickup_area', r.pickup_area, 'dropoff_area', r.dropoff_area,
    'driver_location', case when t.status in ('ACCEPTED', 'ARRIVED_AT_PICKUP', 'IN_PROGRESS')
                             and dl.updated_at > now() - interval '2 minutes'
                            then jsonb_build_object('lat', st_y(dl.location::geometry), 'lng', st_x(dl.location::geometry),
                                                    'heading', dl.heading, 'at', dl.updated_at) end
  )
  from public.trips t
  join public.ride_requests r on r.id = t.request_id
  join public.profiles dp on dp.id = t.driver_id
  join public.vehicles v on v.id = t.vehicle_id
  left join public.driver_locations dl on dl.driver_id = t.driver_id
  where t.share_token = p_share_token
    and (t.status in ('ACCEPTED', 'ARRIVED_AT_PICKUP', 'IN_PROGRESS')
         or coalesce(t.completed_at, t.cancelled_at) > now() - interval '30 minutes')
$$;

-- ---------------------------------------------------------------------------------------------
-- Ratings and safety
-- ---------------------------------------------------------------------------------------------

create function public.rate_trip(p_trip_id uuid, p_stars smallint, p_comment text default null) returns void
language plpgsql security definer set search_path = public as $$
declare v_uid uuid := public._uid(); t public.trips; v_ratee uuid;
begin
  select * into t from public.trips where id = p_trip_id;
  if not found or v_uid not in (t.rider_id, t.driver_id) then perform public._fail('TRIP_NOT_FOUND'); end if;
  if t.status <> 'COMPLETED' then perform public._fail('TRIP_NOT_COMPLETED'); end if;
  v_ratee := case when v_uid = t.rider_id then t.driver_id else t.rider_id end;
  insert into public.trip_ratings (trip_id, rater_id, ratee_id, stars, comment)
  values (t.id, v_uid, v_ratee, p_stars, p_comment);

  if v_ratee = t.driver_id then
    update public.driver_profiles d set (rating_avg, rating_count) =
      (select round(avg(stars), 2), count(*) from public.trip_ratings tr
        join public.trips tt on tt.id = tr.trip_id where tr.ratee_id = d.user_id and tt.driver_id = d.user_id)
     where d.user_id = v_ratee;
  else
    update public.profiles p set (rider_rating_avg, rider_rating_count) =
      (select round(avg(stars), 2), count(*) from public.trip_ratings tr
        join public.trips tt on tt.id = tr.trip_id where tr.ratee_id = p.id and tt.rider_id = p.id)
     where p.id = v_ratee;
  end if;
end $$;

-- Zero-tolerance (IC 8-2.1-19.1): an intoxication report against the driver suspends them
-- immediately pending investigation. They cannot accept new rides; their session closes when
-- the current trip ends.
create function public.report_safety_issue(
  p_trip_id uuid, p_kind public.safety_report_kind, p_details text default null,
  p_lat double precision default null, p_lng double precision default null
) returns uuid
language plpgsql security definer set search_path = public, extensions as $$
declare
  v_uid uuid := public._uid();
  t public.trips;
  v_subject uuid;
  v_action text;
  v_id uuid;
begin
  if p_trip_id is not null then
    select * into t from public.trips where id = p_trip_id;
    if not found or v_uid not in (t.rider_id, t.driver_id) then perform public._fail('TRIP_NOT_FOUND'); end if;
    v_subject := case when v_uid = t.rider_id then t.driver_id else t.rider_id end;
  end if;

  if p_kind = 'INTOXICATION' and v_subject is not null and v_subject = t.driver_id then
    update public.driver_profiles
       set status = 'SUSPENDED', status_reason = 'Zero-tolerance report pending investigation'
     where user_id = v_subject and status <> 'SUSPENDED';
    v_action := 'DRIVER_SUSPENDED';
    if t.status not in ('ACCEPTED', 'ARRIVED_AT_PICKUP', 'IN_PROGRESS') then
      perform public._end_session(t.session_id, 'SUSPENDED');
    end if;
  end if;

  insert into public.safety_reports (trip_id, reporter_id, subject_id, kind, details, location, auto_action)
  values (p_trip_id, v_uid, v_subject, p_kind, p_details,
          case when p_lat is not null and p_lng is not null
               then st_setsrid(st_makepoint(p_lng, p_lat), 4326)::geography end,
          v_action)
  returning id into v_id;
  return v_id;
end $$;
