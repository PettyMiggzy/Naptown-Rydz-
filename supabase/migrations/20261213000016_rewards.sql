-- Rewards that never cost Crüz money out of pocket.
--
-- Riders: Crüz Points by trip length (estimated miles at posting):
--   up to 3 mi -> 25 points, up to 8 mi -> 40 points, longer -> 50 points (1 point = 1 cent).
--   The points come out of the Crüz fee (75c + 25c/mi, max $3), so they are always a minority of it.
--
-- Drivers, all paid as driver_credits (a Stripe transfer) and only from what Crüz actually earned:
--   FOUNDING_DRIVER  drivers who signed up before their state went live keep Crüz's net on their
--                    first founding_driver_rides completed rides.
--   FEE_BACK         every fee_back_every_rides-th completed ride, the driver keeps Crüz's net.
--   MILESTONE        a cash bonus at lifetime ride counts (driver_milestones). Paid once
--                    milestone_budget_bps of Crüz's lifetime net from that driver covers it.
--   REFERRAL         a rider who signed up with a driver's code takes referral_after_rides rides:
--                    the driver gets referral_bonus_cents, once referral_budget_bps of Crüz's net
--                    from that rider covers it.
-- "Crüz's net" on a ride = the Crüz fee minus the rider's points for it, minus any FOUNDING_DRIVER /
-- FEE_BACK credit already paid on it. A ride's net is never negative and is never spent twice by the
-- per-ride rewards; milestone (40%) and referral (50%) budgets together stay under 100%.
-- Everything runs when a completed trip's fare is captured, after the rider's points are earned.

alter table public.platform_config
  add column points_short_max_miles numeric(6, 2) not null default 3 check (points_short_max_miles > 0),
  add column points_short integer not null default 25 check (points_short >= 0),
  add column points_mid_max_miles numeric(6, 2) not null default 8 check (points_mid_max_miles > 0),
  add column points_mid integer not null default 40 check (points_mid >= 0),
  add column founding_driver_rides integer not null default 50 check (founding_driver_rides >= 0),
  add column fee_back_every_rides integer not null default 20 check (fee_back_every_rides >= 0),   -- 0 = off
  add column driver_milestones jsonb not null
    default '[{"rides": 100, "cents": 2500}, {"rides": 500, "cents": 7500}, {"rides": 1000, "cents": 15000}]'::jsonb,
  add column milestone_budget_bps integer not null default 4000 check (milestone_budget_bps between 0 and 10000),
  add column referral_bonus_cents integer not null default 1000 check (referral_bonus_cents >= 0),
  add column referral_after_rides integer not null default 10 check (referral_after_rides >= 1),
  add column referral_budget_bps integer not null default 5000 check (referral_budget_bps between 0 and 10000);

-- ---------------------------------------------------------------------------------------------
-- Rider points by trip length
-- ---------------------------------------------------------------------------------------------

create function public.points_for_miles(p_miles numeric, p_market text default null) returns integer
language sql stable security definer set search_path = public as $$
  select case when p_miles <= c.points_short_max_miles then c.points_short
              when p_miles <= c.points_mid_max_miles then c.points_mid
              else c.points_per_ride end
    from public._cfg(p_market) c
$$;

create or replace function public._points_on_capture() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_points integer;
begin
  if new.payment_status = 'CAPTURED' and old.payment_status is distinct from 'CAPTURED' and new.status = 'COMPLETED' then
    update public.rider_points set status = 'POSTED', trip_id = new.id, updated_at = now()
     where request_id = new.request_id and kind = 'REDEEM' and status = 'HELD';
    v_points := public.points_for_miles((select est_miles from public.ride_requests where id = new.request_id), new.market_id);
    if v_points > 0 then
      insert into public.rider_points (rider_id, kind, points, trip_id, note)
      values (new.rider_id, 'EARN', v_points, new.id, 'Ride completed')
      on conflict do nothing;
    end if;
  end if;
  return new;
end $$;

create or replace function public.my_points() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_uid uuid := public._uid();
  c public.platform_config := public._cfg();
begin
  return jsonb_build_object(
    'balance', public._points_balance(v_uid),
    'held', coalesce((select -sum(points) from public.rider_points where rider_id = v_uid and status = 'HELD'), 0),
    'points_per_ride', c.points_per_ride,
    'earn_tiers', jsonb_build_array(
      jsonb_build_object('up_to_miles', c.points_short_max_miles, 'points', c.points_short),
      jsonb_build_object('up_to_miles', c.points_mid_max_miles, 'points', c.points_mid),
      jsonb_build_object('up_to_miles', null, 'points', c.points_per_ride)),
    'redeem_step', c.points_redeem_step,
    'expire_after_days', c.points_expire_after_days,
    'activity', coalesce((
      select jsonb_agg(jsonb_build_object(
               'kind', x.kind, 'points', x.points, 'status', x.status, 'note', x.note, 'created_at', x.created_at,
               'trip_id', x.trip_id, 'pickup_area', x.pickup_area, 'dropoff_area', x.dropoff_area)
             order by x.created_at desc)
        from (select p.*, r.pickup_area, r.dropoff_area
                from public.rider_points p
                left join public.trips t on t.id = p.trip_id
                left join public.ride_requests r on r.id = coalesce(p.request_id, t.request_id)
               where p.rider_id = v_uid
               order by p.created_at desc
               limit 30) x), '[]'::jsonb));
end $$;

-- ---------------------------------------------------------------------------------------------
-- Driver rewards: schema
-- ---------------------------------------------------------------------------------------------

-- Unambiguous characters only (no 0/O, 1/I/L).
create function public._new_referral_code() returns text
language plpgsql volatile set search_path = public as $$
declare
  a constant text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  v text;
begin
  loop
    v := '';
    for i in 1..6 loop
      v := v || substr(a, 1 + floor(random() * length(a))::int, 1);
    end loop;
    exit when not exists (select 1 from public.driver_profiles where referral_code = v);
  end loop;
  return v;
end $$;

alter table public.driver_profiles
  add column founding_driver boolean not null default false,
  add column referral_code text unique check (referral_code ~ '^[A-Z0-9]{6}$');

alter table public.profiles
  add column referred_by_driver uuid references public.driver_profiles (user_id) on delete set null,
  add column referred_at timestamptz;

-- Drivers who sign up before their state goes live are Founding Drivers. Every driver gets a code.
create function public._driver_profile_rewards_defaults() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    new.founding_driver := not exists (select 1 from public.markets where id = new.home_market_id and status = 'LIVE');
  end if;
  if new.referral_code is null then new.referral_code := public._new_referral_code(); end if;
  return new;
end $$;

create trigger driver_profiles_rewards_defaults before insert on public.driver_profiles
  for each row execute function public._driver_profile_rewards_defaults();

update public.driver_profiles d
   set founding_driver = not exists (select 1 from public.markets m where m.id = d.home_market_id and m.status = 'LIVE'),
       referral_code = coalesce(d.referral_code, public._new_referral_code());

alter table public.driver_credits drop constraint driver_credits_kind_check;
alter table public.driver_credits add constraint driver_credits_kind_check check (kind in (
  'SCREENING_FEE_CREDIT', 'BONUS', 'ADJUSTMENT', 'FOUNDING_DRIVER', 'FEE_BACK', 'MILESTONE', 'REFERRAL'));
alter table public.driver_credits
  add column milestone_rides integer,
  add column referred_rider_id uuid references public.profiles (id) on delete set null;
create unique index driver_credits_one_ride_reward on public.driver_credits (trip_id)
  where kind in ('FOUNDING_DRIVER', 'FEE_BACK');
create unique index driver_credits_one_milestone on public.driver_credits (driver_id, milestone_rides)
  where kind = 'MILESTONE';
create unique index driver_credits_one_referral on public.driver_credits (referred_rider_id)
  where kind = 'REFERRAL';

-- ---------------------------------------------------------------------------------------------
-- Driver rewards: money
-- ---------------------------------------------------------------------------------------------

-- What Crüz kept on a completed, captured trip after rider points and per-ride driver rewards.
create function public._trip_net_cents(p_trip uuid) returns integer
language sql stable security definer set search_path = public as $$
  select greatest(0, t.platform_profit_cents
           - coalesce((select sum(p.points) from public.rider_points p where p.trip_id = t.id and p.kind = 'EARN'), 0)
           - coalesce((select sum(c.amount_cents) from public.driver_credits c
                        where c.trip_id = t.id and c.kind in ('FOUNDING_DRIVER', 'FEE_BACK') and c.status <> 'VOID'), 0))::int
    from public.trips t
   where t.id = p_trip and t.status = 'COMPLETED' and t.payment_status = 'CAPTURED'
$$;

create function public._rewards_on_capture() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  c public.platform_config := public._cfg(new.market_id);
  d public.driver_profiles;
  r public.profiles;
  m jsonb;
  n integer;
  v_net integer;
  v_budget bigint;
  v_rides integer;
begin
  if not (new.payment_status = 'CAPTURED' and old.payment_status is distinct from 'CAPTURED' and new.status = 'COMPLETED') then
    return new;
  end if;
  select * into d from public.driver_profiles where user_id = new.driver_id;
  select count(*) into n from public.trips
   where driver_id = new.driver_id and status = 'COMPLETED' and payment_status = 'CAPTURED';

  -- Per-ride rewards: the driver keeps Crüz's net on this ride.
  v_net := public._trip_net_cents(new.id);
  if v_net > 0 then
    if d.founding_driver and n <= c.founding_driver_rides then
      insert into public.driver_credits (driver_id, kind, amount_cents, reason, trip_id)
      values (new.driver_id, 'FOUNDING_DRIVER', v_net,
              format('Founding Driver: you keep the Crüz fee on ride %s of %s', n, c.founding_driver_rides), new.id)
      on conflict do nothing;
    elsif c.fee_back_every_rides > 0 and n % c.fee_back_every_rides = 0 then
      insert into public.driver_credits (driver_id, kind, amount_cents, reason, trip_id)
      values (new.driver_id, 'FEE_BACK', v_net, format('Ride %s: every %sth ride, you keep the Crüz fee', n, c.fee_back_every_rides), new.id)
      on conflict do nothing;
    end if;
  end if;

  -- Milestones, paid once Crüz's earnings from this driver cover them (checked again on later rides).
  for m in select * from jsonb_array_elements(c.driver_milestones) loop
    if n >= (m ->> 'rides')::int and not exists (
         select 1 from public.driver_credits
          where driver_id = new.driver_id and kind = 'MILESTONE' and milestone_rides = (m ->> 'rides')::int) then
      v_budget := (select coalesce(sum(public._trip_net_cents(t.id)), 0) from public.trips t
                    where t.driver_id = new.driver_id and t.status = 'COMPLETED' and t.payment_status = 'CAPTURED')
                  * c.milestone_budget_bps / 10000
                  - coalesce((select sum(amount_cents) from public.driver_credits
                               where driver_id = new.driver_id and kind = 'MILESTONE' and status <> 'VOID'), 0);
      if v_budget >= (m ->> 'cents')::int then
        insert into public.driver_credits (driver_id, kind, amount_cents, reason, trip_id, milestone_rides)
        values (new.driver_id, 'MILESTONE', (m ->> 'cents')::int, format('%s rides completed', m ->> 'rides'), new.id, (m ->> 'rides')::int)
        on conflict do nothing;
      end if;
    end if;
  end loop;

  -- Referral: the referring driver is paid once the rider has ridden enough to fund it.
  select * into r from public.profiles where id = new.rider_id;
  if r.referred_by_driver is not null and c.referral_bonus_cents > 0
     and not exists (select 1 from public.driver_credits where kind = 'REFERRAL' and referred_rider_id = r.id) then
    select count(*), coalesce(sum(public._trip_net_cents(t.id)), 0) into v_rides, v_budget
      from public.trips t where t.rider_id = r.id and t.status = 'COMPLETED' and t.payment_status = 'CAPTURED';
    if v_rides >= c.referral_after_rides and v_budget * c.referral_budget_bps / 10000 >= c.referral_bonus_cents
       and exists (select 1 from public.driver_profiles where user_id = r.referred_by_driver) then
      insert into public.driver_credits (driver_id, kind, amount_cents, reason, trip_id, referred_rider_id)
      values (r.referred_by_driver, 'REFERRAL', c.referral_bonus_cents,
              format('A rider you referred took %s rides', c.referral_after_rides), new.id, r.id)
      on conflict do nothing;
    end if;
  end if;
  return new;
end $$;

-- Named to sort after trips_points_on_capture: trigger order is alphabetical, and the rider's
-- points must exist before Crüz's net is worked out.
create trigger trips_rewards_on_capture after update of payment_status on public.trips
  for each row execute function public._rewards_on_capture();

-- ---------------------------------------------------------------------------------------------
-- RPCs
-- ---------------------------------------------------------------------------------------------

-- A new rider enters the code of the driver who invited them (before their first completed ride).
create function public.apply_referral_code(p_code text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := public._uid();
  v_driver uuid;
  v_name text;
begin
  select d.user_id, p.first_name into v_driver, v_name
    from public.driver_profiles d join public.profiles p on p.id = d.user_id
   where d.referral_code = upper(regexp_replace(coalesce(p_code, ''), '\s', '', 'g'));
  if v_driver is null then perform public._fail('REFERRAL_CODE_NOT_FOUND'); end if;
  if v_driver = v_uid then perform public._fail('REFERRAL_OWN_CODE'); end if;
  if (select referred_by_driver from public.profiles where id = v_uid) is not null then
    perform public._fail('REFERRAL_ALREADY_SET');
  end if;
  if exists (select 1 from public.trips where rider_id = v_uid and status = 'COMPLETED') then
    perform public._fail('REFERRAL_TOO_LATE');
  end if;
  update public.profiles set referred_by_driver = v_driver, referred_at = now() where id = v_uid;
  return jsonb_build_object('driver_first_name', v_name);
end $$;

create function public.my_driver_rewards() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_uid uuid := public._uid();
  d public.driver_profiles;
  c public.platform_config;
  n integer;
begin
  select * into d from public.driver_profiles where user_id = v_uid;
  if not found then perform public._fail('NOT_A_DRIVER'); end if;
  c := public._cfg(d.home_market_id);
  select count(*) into n from public.trips
   where driver_id = v_uid and status = 'COMPLETED' and payment_status = 'CAPTURED';
  return jsonb_build_object(
    'rides', n,
    'founding_driver', d.founding_driver,
    'founding_rides', c.founding_driver_rides,
    'founding_rides_left', case when d.founding_driver then greatest(0, c.founding_driver_rides - n) else 0 end,
    'fee_back_every_rides', c.fee_back_every_rides,
    'next_fee_back_ride', case when c.fee_back_every_rides > 0
                               then (n / c.fee_back_every_rides + 1) * c.fee_back_every_rides end,
    'milestones', (select coalesce(jsonb_agg(jsonb_build_object(
                     'rides', (m ->> 'rides')::int, 'cents', (m ->> 'cents')::int,
                     'paid', exists (select 1 from public.driver_credits x where x.driver_id = v_uid
                                      and x.kind = 'MILESTONE' and x.milestone_rides = (m ->> 'rides')::int))
                     order by (m ->> 'rides')::int), '[]'::jsonb)
                   from jsonb_array_elements(c.driver_milestones) m),
    'referral_code', d.referral_code,
    'referral_bonus_cents', c.referral_bonus_cents,
    'referral_after_rides', c.referral_after_rides,
    'referred_riders', (select count(*) from public.profiles where referred_by_driver = v_uid),
    'referrals_paid', (select count(*) from public.driver_credits where driver_id = v_uid and kind = 'REFERRAL'),
    'total_rewards_cents', coalesce((select sum(amount_cents) from public.driver_credits
                                      where driver_id = v_uid and status <> 'VOID'
                                        and kind in ('FOUNDING_DRIVER', 'FEE_BACK', 'MILESTONE', 'REFERRAL')), 0),
    'recent', coalesce((select jsonb_agg(jsonb_build_object('kind', x.kind, 'cents', x.amount_cents, 'reason', x.reason,
                                                            'status', x.status, 'created_at', x.created_at) order by x.created_at desc)
                          from (select * from public.driver_credits
                                 where driver_id = v_uid and kind in ('FOUNDING_DRIVER', 'FEE_BACK', 'MILESTONE', 'REFERRAL')
                                 order by created_at desc limit 20) x), '[]'::jsonb));
end $$;

-- ---------------------------------------------------------------------------------------------
-- Privileges
-- ---------------------------------------------------------------------------------------------
revoke execute on function
  public.points_for_miles(numeric, text), public._new_referral_code(), public._driver_profile_rewards_defaults(),
  public._trip_net_cents(uuid), public._rewards_on_capture(), public.apply_referral_code(text), public.my_driver_rewards()
from public, anon, authenticated;

grant execute on function public.points_for_miles(numeric, text), public.apply_referral_code(text),
  public.my_driver_rewards() to authenticated;

-- Riders and drivers can't write the new columns directly (profiles only grants update on name
-- and photo columns), so a referral can only be set through apply_referral_code.
