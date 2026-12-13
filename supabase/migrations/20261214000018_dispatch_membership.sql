-- Dispatch + driver membership.
--
-- A new (or re-opened, or raised) ride request is handed out like this:
--   1. First dibs: drivers with an active DRIVER membership within member_first_dibs_radius_miles
--      of the pickup see it on the members' board for member_first_dibs_seconds; first tap wins.
--      If none are nearby, this step is skipped.
--   2. Offers: then it is offered to one driver at a time, closest first (members included), for
--      offer_seconds each. Passing or letting it time out never counts against anyone.
--   3. Members can still grab it from the board (within the accept radius) at any time after
--      first dibs; a member's grab withdraws the outstanding offer.
-- Drivers can set auto-accept rules (minimum $/mile and net, maximum pickup distance): an offer
-- or first-dibs ride that meets them is accepted for the driver without a tap.
-- dispatch_mode = 'BOARD' turns all of this off: every eligible driver uses the board as before.
-- The Crüz fee is the same for members and non-members.

alter table public.platform_config
  add column dispatch_mode text not null default 'DISPATCH' check (dispatch_mode in ('DISPATCH', 'BOARD')),
  add column offer_seconds integer not null default 15 check (offer_seconds between 5 and 120),
  add column member_first_dibs_seconds integer not null default 20 check (member_first_dibs_seconds between 0 and 300),
  add column member_first_dibs_radius_miles numeric(6, 2) not null default 3 check (member_first_dibs_radius_miles >= 0),
  add column busy_area_min_requests integer not null default 2 check (busy_area_min_requests >= 2);

alter table public.ride_requests
  add column dispatch_round integer not null default 0,
  add column dispatch_bid_cents integer,
  add column dispatch_started_at timestamptz,
  add column first_dibs_until timestamptz;

alter table public.driver_profiles
  add column auto_accept_enabled boolean not null default false,
  add column auto_accept_min_cents_per_mile integer not null default 120 check (auto_accept_min_cents_per_mile >= 0),
  add column auto_accept_min_net_cents integer not null default 0 check (auto_accept_min_net_cents >= 0),
  add column auto_accept_max_pickup_miles numeric(4, 1) not null default 3 check (auto_accept_max_pickup_miles > 0);

create table public.ride_offers (
  id bigint generated always as identity primary key,
  request_id uuid not null references public.ride_requests (id) on delete cascade,
  driver_id uuid not null references public.profiles (id) on delete cascade,
  round integer not null,
  status text not null default 'OFFERED' check (status in ('OFFERED', 'ACCEPTED', 'DECLINED', 'EXPIRED', 'WITHDRAWN')),
  pickup_miles numeric(6, 1) not null,
  offered_at timestamptz not null default now(),
  expires_at timestamptz not null,
  responded_at timestamptz,
  unique (request_id, driver_id, round)
);
create unique index ride_offers_one_live_per_request on public.ride_offers (request_id) where status = 'OFFERED';
create unique index ride_offers_one_live_per_driver on public.ride_offers (driver_id) where status = 'OFFERED';
create index ride_offers_live_expiry on public.ride_offers (expires_at) where status = 'OFFERED';

alter table public.ride_offers enable row level security;
create policy "own offers" on public.ride_offers for select to authenticated using (driver_id = auth.uid());

insert into public.subscription_plans (audience, name, price_cents, billing_interval)
select 'DRIVER', 'Crüz Driver Membership', 2000, 'month'
 where not exists (select 1 from public.subscription_plans where audience = 'DRIVER' and is_active);

-- ---------------------------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------------------------

-- What the driver takes home on a request: the offer minus card fees, insurance on pickup + trip
-- miles and the Crüz fee (set by trip miles), plus any pre-tip. Same math as the board.
create function public._driver_net_cents(p_bid integer, p_tip integer, p_est_miles numeric, p_pick_mi numeric, p_market text)
returns integer language sql stable security definer set search_path = public as $$
  select (greatest(0, p_bid - public.processing_fee_cents(p_bid)
                      - public.insurance_fee_cents(p_est_miles + p_pick_mi, p_market)
                      - public.platform_fee_cents(p_est_miles, p_market))
          + p_tip - public._tip_fee_cents(p_tip, false, p_market))::integer
$$;

create function public._is_member(p_driver uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.has_active_subscription(p_driver, 'DRIVER')
$$;

-- Drivers who could take request r right now, closest first. Online, fresh GPS, approved with no
-- blockers, same market, no active trip, no other live offer, never on a trip for this request.
create function public._dispatch_candidates(p_request uuid, p_radius_miles numeric)
returns table (driver_id uuid, pickup_miles numeric, is_member boolean)
language sql stable security definer set search_path = public, extensions as $$
  select dl.driver_id, round((st_distance(dl.location, r.pickup, false) / 1609.344)::numeric, 1),
         public._is_member(dl.driver_id)
    from public.ride_requests r
    join public.driver_locations dl on dl.is_online and dl.updated_at > now() - interval '2 minutes'
                                   and st_dwithin(dl.location, r.pickup, p_radius_miles * 1609.344)
    join public.driver_profiles d on d.user_id = dl.driver_id and d.home_market_id = r.market_id
   where r.id = p_request
     and dl.driver_id <> r.rider_id
     and exists (select 1 from public.driver_sessions s where s.driver_id = dl.driver_id and s.ended_at is null)
     and not exists (select 1 from public.trips t where t.driver_id = dl.driver_id
                       and t.status in ('ACCEPTED', 'ARRIVED_AT_PICKUP', 'IN_PROGRESS'))
     and not exists (select 1 from public.trips t where t.driver_id = dl.driver_id and t.request_id = r.id)
     and not exists (select 1 from public.ride_offers o where o.driver_id = dl.driver_id and o.status = 'OFFERED')
     and cardinality(public._online_blockers(dl.driver_id)) = 0
   order by st_distance(dl.location, r.pickup, false)
$$;

create function public._auto_accept_ok(p_driver uuid, p_request uuid, p_pick_mi numeric) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((
    select d.auto_accept_enabled
       and p_pick_mi <= d.auto_accept_max_pickup_miles
       and x.net >= d.auto_accept_min_net_cents
       and x.net * 1.0 / nullif(r.est_miles + p_pick_mi, 0) >= d.auto_accept_min_cents_per_mile
      from public.driver_profiles d, public.ride_requests r,
           lateral (select public._driver_net_cents(r.bid_cents, r.tip_cents, r.est_miles, p_pick_mi, r.market_id) as net) x
     where d.user_id = p_driver and r.id = p_request), false)
$$;

create function public._broadcast_board(p_request uuid, p_status text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if to_regprocedure('realtime.send(jsonb,text,text,boolean)') is not null then
    execute 'select realtime.send($1, $2, $3, $4)'
      using jsonb_build_object('request_id', p_request, 'status', p_status), 'board_changed', 'ride-board', false;
  end if;
end $$;

create function public._notify_offers() returns void
language plpgsql security definer set search_path = public as $$
begin
  -- Carries no data: each driver's app re-reads its own offer (my_ride_offer) on a ping.
  if to_regprocedure('realtime.send(jsonb,text,text,boolean)') is not null then
    execute 'select realtime.send($1, $2, $3, $4)' using '{}'::jsonb, 'offers_changed', 'ride-board', false;
  end if;
end $$;

-- ---------------------------------------------------------------------------------------------
-- Accepting (shared by a driver's tap, an offer and auto-accept)
-- ---------------------------------------------------------------------------------------------

create function public._accept_for_driver(p_driver uuid, p_request_id uuid) returns uuid
language plpgsql security definer set search_path = public, extensions as $$
declare
  s public.driver_sessions;
  r public.ride_requests;
  v_market text := (select home_market_id from public.driver_profiles where user_id = p_driver);
  c public.platform_config := public._cfg(v_market);
  v_trip uuid;
  v_pickup_m double precision;
  v_req_market text;
begin
  if cardinality(public._online_blockers(p_driver)) > 0 then perform public._fail('NOT_ELIGIBLE'); end if;
  select * into s from public.driver_sessions where driver_id = p_driver and ended_at is null;
  if not found then perform public._fail('NOT_ONLINE'); end if;
  if exists (select 1 from public.trips where driver_id = p_driver and status in ('ACCEPTED', 'ARRIVED_AT_PICKUP', 'IN_PROGRESS')) then
    perform public._fail('ACTIVE_TRIP');
  end if;

  -- Accept radius is enforced here against the server-held position, not by the app.
  select rr.market_id into v_req_market from public.ride_requests rr where rr.id = p_request_id;
  if v_req_market is distinct from v_market then perform public._fail('REQUEST_UNAVAILABLE'); end if;
  select st_distance(dl.location, rr.pickup, false) into v_pickup_m
    from public.driver_locations dl, public.ride_requests rr
   where dl.driver_id = p_driver and rr.id = p_request_id and dl.updated_at > now() - interval '2 minutes';
  if v_pickup_m is null then perform public._fail('LOCATION_STALE'); end if;
  if v_pickup_m > c.accept_radius_miles * 1609.344 then
    perform public._fail('OUTSIDE_ACCEPT_RADIUS', round((v_pickup_m / 1609.344)::numeric, 1)::text);
  end if;

  -- A driver who backed out of this request (or was auto-cancelled) can't grab it again.
  if exists (select 1 from public.trips where request_id = p_request_id and driver_id = p_driver) then
    perform public._fail('REQUEST_UNAVAILABLE');
  end if;
  update public.ride_requests
     set status = 'ACCEPTED'
   where id = p_request_id and status = 'OPEN' and expires_at > now() and rider_id <> p_driver
  returning * into r;
  if not found then perform public._fail('REQUEST_UNAVAILABLE'); end if;

  insert into public.trips (request_id, market_id, rider_id, driver_id, vehicle_id, session_id, fare_cents,
                            platform_profit_cents, processing_fee_cents, accept_pickup_m, tip_cents)
  values (r.id, r.market_id, r.rider_id, p_driver, s.vehicle_id, s.id, r.bid_cents,
          c.platform_profit_cents, public.processing_fee_cents(r.bid_cents), v_pickup_m, r.tip_cents)
  returning id into v_trip;

  insert into public.trip_secrets (trip_id, pickup_pin)
  values (v_trip, lpad(((('x' || encode(extensions.gen_random_bytes(4), 'hex'))::bit(32)::bigint) % 10000)::text, 4, '0'));

  update public.bids set status = case when driver_id = p_driver then 'ACCEPTED'::public.bid_status else 'EXPIRED'::public.bid_status end
   where request_id = r.id and status = 'PENDING';

  -- Settle the request's offers: the taker's (if any) is accepted, anyone else's is withdrawn.
  update public.ride_offers
     set status = case when driver_id = p_driver then 'ACCEPTED' else 'WITHDRAWN' end, responded_at = now()
   where request_id = r.id and status = 'OFFERED';

  perform public._broadcast_board(r.id, 'ACCEPTED');
  perform public._notify_offers();
  return v_trip;
end $$;

-- ---------------------------------------------------------------------------------------------
-- The dispatcher. Idempotent: safe to call on every event and from the ticker.
-- ---------------------------------------------------------------------------------------------

create function public._dispatch(p_request uuid) returns void
language plpgsql security definer set search_path = public, extensions as $$
declare
  r public.ride_requests;
  c public.platform_config;
  cand record;
  v_offer_live boolean;
begin
  select * into r from public.ride_requests where id = p_request for update skip locked;
  if not found then return; end if;
  c := public._cfg(r.market_id);
  if c.dispatch_mode <> 'DISPATCH' then return; end if;

  if r.status <> 'OPEN' or r.expires_at <= now() then
    update public.ride_offers set status = 'WITHDRAWN', responded_at = now()
     where request_id = r.id and status = 'OFFERED';
    return;
  end if;

  -- New request, or the rider raised the offer: start a fresh round (anyone may be offered again).
  if r.dispatch_started_at is null or r.dispatch_bid_cents is distinct from r.bid_cents then
    update public.ride_offers set status = 'WITHDRAWN', responded_at = now()
     where request_id = r.id and status = 'OFFERED';
    r.dispatch_round := r.dispatch_round + 1;
    r.first_dibs_until := case when c.member_first_dibs_seconds > 0 and exists (
        select 1 from public._dispatch_candidates(r.id, least(c.member_first_dibs_radius_miles, c.accept_radius_miles)) x
         where x.is_member)
      then now() + make_interval(secs => c.member_first_dibs_seconds) else now() end;
    update public.ride_requests
       set dispatch_round = r.dispatch_round, dispatch_bid_cents = r.bid_cents,
           dispatch_started_at = now(), first_dibs_until = r.first_dibs_until
     where id = r.id;

    -- Members with matching auto-accept rules take it at once, closest first.
    if r.first_dibs_until > now() then
      for cand in
        select * from public._dispatch_candidates(r.id, least(c.member_first_dibs_radius_miles, c.accept_radius_miles))
         where is_member
      loop
        if public._auto_accept_ok(cand.driver_id, r.id, cand.pickup_miles) then
          begin
            perform public._accept_for_driver(cand.driver_id, r.id);
            return;
          exception when others then null;   -- try the next one
          end;
        end if;
      end loop;
      perform public._broadcast_board(r.id, 'OPEN');
      return;
    end if;
  end if;

  if r.first_dibs_until > now() then return; end if;   -- still members' first dibs

  update public.ride_offers set status = 'EXPIRED', responded_at = now()
   where request_id = r.id and status = 'OFFERED' and expires_at <= now();
  select exists (select 1 from public.ride_offers where request_id = r.id and status = 'OFFERED') into v_offer_live;
  if v_offer_live then return; end if;

  -- Closest driver not yet offered this round.
  for cand in
    select x.* from public._dispatch_candidates(r.id, c.accept_radius_miles) x
     where not exists (select 1 from public.ride_offers o
                        where o.request_id = r.id and o.driver_id = x.driver_id and o.round = r.dispatch_round)
  loop
    if public._auto_accept_ok(cand.driver_id, r.id, cand.pickup_miles) then
      begin
        perform public._accept_for_driver(cand.driver_id, r.id);
        return;
      exception when others then null;
      end;
    end if;
    insert into public.ride_offers (request_id, driver_id, round, pickup_miles, expires_at)
    values (r.id, cand.driver_id, r.dispatch_round, cand.pickup_miles, now() + make_interval(secs => c.offer_seconds))
    on conflict do nothing;
    if found then
      perform public._notify_offers();
      return;
    end if;
  end loop;
  -- Nobody left to offer it to: it stays on the members' board, and the ticker tries again as
  -- drivers come online or finish trips (they haven't been offered it this round).
end $$;

-- Runs every few seconds (pg_cron): times out offers, ends first-dibs windows, retries.
create function public.dispatch_tick() returns integer
language plpgsql security definer set search_path = public as $$
declare v_id uuid; n integer := 0;
begin
  for v_id in
    select r.id from public.ride_requests r
     where (r.status = 'OPEN' and r.expires_at > now() - interval '10 minutes')
        or exists (select 1 from public.ride_offers o where o.request_id = r.id and o.status = 'OFFERED')
  loop
    begin
      perform public._dispatch(v_id);
      n := n + 1;
    exception when others then
      raise warning 'dispatch % failed: %', v_id, sqlerrm;
    end;
  end loop;
  return n;
end $$;

-- Every board ping for an open request (posted, raised, re-opened after a driver cancelled, tip
-- changed, cancelled) also runs the dispatcher. A dispatcher failure never blocks the rider.
create or replace function public._notify_board(p_request uuid, p_status text) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public._broadcast_board(p_request, p_status);
  if p_status in ('OPEN', 'CANCELLED') then
    begin
      perform public._dispatch(p_request);
    exception when others then
      raise warning 'dispatch % failed: %', p_request, sqlerrm;
    end;
  end if;
end $$;

-- ---------------------------------------------------------------------------------------------
-- Driver-facing RPCs
-- ---------------------------------------------------------------------------------------------

create or replace function public.accept_ride_request(p_request_id uuid) returns uuid
language plpgsql security definer set search_path = public, extensions as $$
declare
  v_uid uuid := public._uid();
  r public.ride_requests;
  c public.platform_config;
  v_pick_m double precision;
begin
  select * into r from public.ride_requests where id = p_request_id;
  if not found then perform public._fail('REQUEST_UNAVAILABLE'); end if;
  c := public._cfg(r.market_id);
  if c.dispatch_mode = 'DISPATCH' and not exists (
       select 1 from public.ride_offers o where o.request_id = r.id and o.driver_id = v_uid
          and o.status = 'OFFERED' and o.expires_at > now() - interval '2 seconds') then
    -- Without a live offer, only members may take it from the board: inside the first-dibs
    -- radius during first dibs, anywhere in the accept radius after.
    if not public._is_member(v_uid) then perform public._fail('OFFER_REQUIRED'); end if;
    if r.first_dibs_until > now() then
      select st_distance(dl.location, r.pickup, false) into v_pick_m
        from public.driver_locations dl where dl.driver_id = v_uid and dl.updated_at > now() - interval '2 minutes';
      if v_pick_m is null or v_pick_m > c.member_first_dibs_radius_miles * 1609.344 then
        perform public._fail('FIRST_DIBS_NEARBY_ONLY', ceil(extract(epoch from r.first_dibs_until - now()))::text);
      end if;
    end if;
  end if;
  return public._accept_for_driver(v_uid, p_request_id);
end $$;

create function public.decline_ride_offer(p_offer_id bigint) returns void
language plpgsql security definer set search_path = public as $$
declare v_request uuid;
begin
  update public.ride_offers set status = 'DECLINED', responded_at = now()
   where id = p_offer_id and driver_id = public._uid() and status = 'OFFERED'
  returning request_id into v_request;
  if v_request is null then return; end if;   -- already expired or taken: nothing to do
  perform public._dispatch(v_request);
end $$;

-- The driver's live offer, with the same numbers as a board card, or null.
create function public.my_ride_offer() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'offer_id', o.id, 'request_id', r.id, 'expires_at', o.expires_at,
    'seconds_left', greatest(0, ceil(extract(epoch from o.expires_at - now())))::int,
    'pickup_area', r.pickup_area, 'dropoff_area', r.dropoff_area,
    'est_miles', r.est_miles, 'est_minutes', r.est_minutes,
    'bid_cents', r.bid_cents, 'tip_cents', r.tip_cents, 'raised_from_cents', r.original_bid_cents,
    'pickup_miles', o.pickup_miles,
    'est_driver_net_cents', x.net,
    'cents_per_mile', round(x.net::numeric / 100 / nullif(r.est_miles + o.pickup_miles, 0), 2),
    'rider_rating', p.rider_rating_avg)
    from public.ride_offers o
    join public.ride_requests r on r.id = o.request_id and r.status = 'OPEN'
    join public.profiles p on p.id = r.rider_id
    cross join lateral (select public._driver_net_cents(r.bid_cents, r.tip_cents, r.est_miles, o.pickup_miles, r.market_id) as net) x
   where o.driver_id = public._uid() and o.status = 'OFFERED' and o.expires_at > now()
   limit 1
$$;

create function public.set_auto_accept(p_enabled boolean, p_min_cents_per_mile integer,
                                       p_min_net_cents integer, p_max_pickup_miles numeric) returns void
language plpgsql security definer set search_path = public as $$
begin
  if p_min_cents_per_mile < 0 or p_min_net_cents < 0 or p_max_pickup_miles <= 0 or p_max_pickup_miles > 10 then
    perform public._fail('INVALID_AUTO_ACCEPT');
  end if;
  update public.driver_profiles
     set auto_accept_enabled = coalesce(p_enabled, false),
         auto_accept_min_cents_per_mile = p_min_cents_per_mile,
         auto_accept_min_net_cents = p_min_net_cents,
         auto_accept_max_pickup_miles = round(p_max_pickup_miles, 1)
   where user_id = public._uid();
  if not found then perform public._fail('NOT_A_DRIVER'); end if;
end $$;

create function public.my_membership() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'is_member', public._is_member(d.user_id),
    'status', s.status, 'current_period_end', s.current_period_end, 'cancel_at_period_end', s.cancel_at_period_end,
    'price_cents', (select price_cents from public.subscription_plans where audience = 'DRIVER' and is_active
                     order by created_at limit 1),
    'dispatch_mode', c.dispatch_mode, 'offer_seconds', c.offer_seconds,
    'first_dibs_seconds', c.member_first_dibs_seconds, 'first_dibs_radius_miles', c.member_first_dibs_radius_miles,
    'auto_accept', jsonb_build_object('enabled', d.auto_accept_enabled,
                                      'min_cents_per_mile', d.auto_accept_min_cents_per_mile,
                                      'min_net_cents', d.auto_accept_min_net_cents,
                                      'max_pickup_miles', d.auto_accept_max_pickup_miles))
    from public.driver_profiles d
    cross join lateral public._cfg(d.home_market_id) c
    left join lateral (select s.* from public.subscriptions s join public.subscription_plans p on p.id = s.plan_id
                        where s.user_id = d.user_id and p.audience = 'DRIVER'
                        order by s.updated_at desc limit 1) s on true
   where d.user_id = public._uid()
$$;

-- Members' busy-areas map: where riders have asked for rides in the last hour, in ~0.7-mile grid
-- cells. Cells with fewer than busy_area_min_requests are left out so no one rider can be located.
create function public.busy_areas() returns table (lat double precision, lng double precision,
                                                   requests_last_hour integer, open_now integer)
language plpgsql stable security definer set search_path = public, extensions as $$
declare
  v_uid uuid := public._uid();
  v_market text := (select home_market_id from public.driver_profiles where user_id = v_uid);
  c public.platform_config := public._cfg(v_market);
begin
  if c.dispatch_mode = 'DISPATCH' and not public._is_member(v_uid) then perform public._fail('MEMBERS_ONLY'); end if;
  return query
  select (floor(st_y(r.pickup::geometry) * 100) + 0.5) / 100, (floor(st_x(r.pickup::geometry) * 100) + 0.5) / 100,
         count(*)::int,
         count(*) filter (where r.status = 'OPEN' and r.expires_at > now())::int
    from public.ride_requests r
   where r.market_id = v_market and r.created_at > now() - interval '1 hour'
   group by 1, 2
  having count(*) >= c.busy_area_min_requests
   order by 3 desc
   limit 200;
end $$;

-- The board is the members' tool under DISPATCH. It now says, per ride, whether first dibs is on
-- and whether the ride is currently being offered to this driver.
drop function public.ride_board(double precision, double precision);
create function public.ride_board(p_lat double precision default null, p_lng double precision default null)
returns table (
  request_id uuid, pickup_area text, dropoff_area text,
  approx_pickup_lat double precision, approx_pickup_lng double precision,
  est_miles numeric, est_minutes integer, bid_cents integer, tip_cents integer, raised_from_cents integer,
  pickup_miles numeric, est_driver_net_cents integer, cents_per_mile numeric,
  can_accept boolean, miles_to_unlock numeric,
  seats smallint, rider_rating numeric, expires_at timestamptz,
  first_dibs_until timestamptz
)
language plpgsql stable security definer set search_path = public, extensions as $$
declare
  v_uid uuid := public._uid();
  v_market text := (select home_market_id from public.driver_profiles where user_id = v_uid);
  c public.platform_config := public._cfg(v_market);
  v_loc geography;
  v_online boolean;
  v_blockers text[] := public._online_blockers(v_uid);
  v_member boolean := public._is_member(v_uid);
begin
  -- Browsing needs an approved driver; subscription/payout gaps only block going online.
  if exists (select 1 from unnest(v_blockers) b where b like 'DRIVER\_%' or b = 'NOT_A_DRIVER') then
    perform public._fail('NOT_ELIGIBLE', array_to_string(v_blockers, ','));
  end if;
  if c.dispatch_mode = 'DISPATCH' and not v_member then perform public._fail('MEMBERS_ONLY'); end if;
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
    select x.*, public._driver_net_cents(x.bid_cents, x.tip_cents, x.est_miles, x.pick_mi, v_market) as net
      from (select r.*, (st_distance(r.pickup, v_loc, false) / 1609.344)::numeric as pick_mi
              from public.ride_requests r
     where r.status = 'OPEN' and r.expires_at > now() and r.rider_id <> v_uid
       and r.market_id = v_market
       and not exists (select 1 from public.trips tr where tr.request_id = r.id and tr.driver_id = v_uid)
       and st_dwithin(r.pickup, v_loc, c.browse_radius_miles * 1609.344)) x
  )
  select b.id, b.pickup_area, b.dropoff_area,
         round(st_y(b.pickup::geometry)::numeric, 2)::double precision,
         round(st_x(b.pickup::geometry)::numeric, 2)::double precision,
         b.est_miles, b.est_minutes, b.bid_cents, b.tip_cents, b.original_bid_cents,
         round(b.pick_mi, 1),
         b.net,
         round(b.net::numeric / 100 / nullif(b.est_miles + b.pick_mi, 0), 2),
         v_online and cardinality(v_blockers) = 0 and b.pick_mi <= c.accept_radius_miles
           and (c.dispatch_mode = 'BOARD' or b.first_dibs_until is null or b.first_dibs_until <= now()
                or b.pick_mi <= c.member_first_dibs_radius_miles),
         round(greatest(0, b.pick_mi - case when c.dispatch_mode = 'DISPATCH' and b.first_dibs_until > now()
                                            then least(c.member_first_dibs_radius_miles, c.accept_radius_miles)
                                            else c.accept_radius_miles end), 1),
         b.seats, p.rider_rating_avg, b.expires_at,
         case when c.dispatch_mode = 'DISPATCH' and b.first_dibs_until > now() then b.first_dibs_until end
    from board b
    join public.profiles p on p.id = b.rider_id
   order by (b.pick_mi <= c.accept_radius_miles) desc, b.pick_mi
   limit 100;
end $$;

-- Stripe Billing -> subscriptions (called by the stripe-webhook function with the service role).
create function public._sync_subscription(p_user uuid, p_stripe_subscription_id text, p_stripe_price_id text,
                                          p_status text, p_current_period_end timestamptz,
                                          p_cancel_at_period_end boolean) returns void
language plpgsql security definer set search_path = public as $$
declare v_plan uuid;
begin
  select id into v_plan from public.subscription_plans where stripe_price_id = p_stripe_price_id;
  if v_plan is null then
    -- First event for this Stripe price: attach it to the active driver plan.
    update public.subscription_plans set stripe_price_id = p_stripe_price_id
     where id = (select id from public.subscription_plans
                  where audience = 'DRIVER' and is_active and stripe_price_id is null order by created_at limit 1)
    returning id into v_plan;
  end if;
  if v_plan is null then perform public._fail('UNKNOWN_PRICE', p_stripe_price_id); end if;
  insert into public.subscriptions (user_id, plan_id, stripe_subscription_id, status, current_period_end, cancel_at_period_end)
  values (p_user, v_plan, p_stripe_subscription_id, p_status::public.subscription_status, p_current_period_end,
          coalesce(p_cancel_at_period_end, false))
  on conflict (stripe_subscription_id) do update
     set status = excluded.status, current_period_end = excluded.current_period_end,
         cancel_at_period_end = excluded.cancel_at_period_end, plan_id = excluded.plan_id;
end $$;

-- ---------------------------------------------------------------------------------------------
-- Schedule + privileges
-- ---------------------------------------------------------------------------------------------
do $$
begin
  if to_regnamespace('cron') is not null then
    perform cron.unschedule(jobid) from cron.job where jobname = 'dispatch-tick';
    perform cron.schedule('dispatch-tick', '5 seconds', 'select public.dispatch_tick()');
  end if;
end $$;

revoke execute on function
  public._driver_net_cents(integer, integer, numeric, numeric, text), public._is_member(uuid),
  public._dispatch_candidates(uuid, numeric), public._auto_accept_ok(uuid, uuid, numeric), public._notify_offers(), public._broadcast_board(uuid, text),
  public._accept_for_driver(uuid, uuid), public._dispatch(uuid), public.dispatch_tick(), public._notify_board(uuid, text),
  public.accept_ride_request(uuid), public.decline_ride_offer(bigint), public.my_ride_offer(),
  public.set_auto_accept(boolean, integer, integer, numeric), public.my_membership(), public.busy_areas(),
  public.ride_board(double precision, double precision),
  public._sync_subscription(uuid, text, text, text, timestamptz, boolean)
from public, anon, authenticated;

grant execute on function
  public.accept_ride_request(uuid), public.decline_ride_offer(bigint), public.my_ride_offer(),
  public.set_auto_accept(boolean, integer, integer, numeric), public.my_membership(), public.busy_areas(),
  public.ride_board(double precision, double precision)
to authenticated;
grant execute on function public._sync_subscription(uuid, text, text, text, timestamptz, boolean) to service_role;
