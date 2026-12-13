-- Day-one business metrics: one row per Indiana-time day in metrics_daily, refreshed hourly by
-- pg_cron (today and yesterday, so late completions land on the right day). kpi_summary() gives
-- the last N days next to the N days before. Both are for the owner/service role only.

create table public.metrics_daily (
  day date primary key,
  -- Growth
  new_riders integer not null default 0,
  new_drivers integer not null default 0,
  drivers_approved integer not null default 0,
  waitlist_signups integer not null default 0,
  -- Demand and fill
  requests integer not null default 0,
  requests_filled integer not null default 0,
  requests_unfilled integer not null default 0,
  fill_rate_pct numeric(5, 1),
  median_seconds_to_accept integer,
  median_minutes_to_pickup numeric(6, 1),
  offers_made integer not null default 0,
  offers_passed integer not null default 0,
  offers_timed_out integer not null default 0,
  -- Trips
  trips_completed integer not null default 0,
  trips_cancelled integer not null default 0,
  trip_miles numeric(10, 1) not null default 0,
  avg_fare_cents integer,
  -- Money (cents)
  rider_paid_cents bigint not null default 0,
  tips_cents bigint not null default 0,
  cruz_fee_cents bigint not null default 0,
  points_credit_cents bigint not null default 0,
  driver_rewards_cents bigint not null default 0,
  cruz_net_cents bigint not null default 0,
  insurance_cents bigint not null default 0,
  card_fees_cents bigint not null default 0,
  cancel_fees_cents bigint not null default 0,
  driver_earnings_cents bigint not null default 0,
  -- People
  active_riders integer not null default 0,
  repeat_riders integer not null default 0,
  active_drivers integer not null default 0,
  driver_online_hours numeric(10, 1) not null default 0,
  driver_earnings_per_online_hour_cents integer,
  avg_rating numeric(3, 2),
  members_active integer not null default 0,
  updated_at timestamptz not null default now()
);
alter table public.metrics_daily enable row level security;   -- no policies: service role only

create function public.capture_metrics(p_day date) returns void
language plpgsql security definer set search_path = public as $$
declare
  tz constant text := 'America/Indiana/Indianapolis';
  d0 timestamptz := (p_day::timestamp at time zone tz);
  d1 timestamptz := ((p_day + 1)::timestamp at time zone tz);
begin
  insert into public.metrics_daily as m (day) values (p_day) on conflict (day) do nothing;

  with
  req as (select r.*, exists (select 1 from public.trips t where t.request_id = r.id) as filled
            from public.ride_requests r where r.created_at >= d0 and r.created_at < d1),
  acc as (select extract(epoch from t.accepted_at - r.created_at) as secs,
                 extract(epoch from t.arrived_at - t.accepted_at) / 60 as pick_min
            from public.trips t join public.ride_requests r on r.id = t.request_id
           where t.accepted_at >= d0 and t.accepted_at < d1
             and t.accepted_at = (select min(t2.accepted_at) from public.trips t2 where t2.request_id = r.id)),
  done as (select t.*, r.est_miles from public.trips t join public.ride_requests r on r.id = t.request_id
            where t.status = 'COMPLETED' and t.completed_at >= d0 and t.completed_at < d1),
  canc as (select t.* from public.trips t where t.status = 'CANCELLED' and t.cancelled_at >= d0 and t.cancelled_at < d1),
  rewards as (select coalesce(sum(amount_cents), 0) as c from public.driver_credits
               where created_at >= d0 and created_at < d1 and coalesce(status, '') <> 'VOID'),
  online as (select coalesce(sum(extract(epoch from least(coalesce(s.ended_at, now()), d1) - greatest(s.started_at, d0))), 0) / 3600 as hrs
               from public.driver_sessions s
              where s.started_at < d1 and coalesce(s.ended_at, now()) > d0),
  offers as (select count(*) as made,
                    count(*) filter (where status = 'DECLINED') as passed,
                    count(*) filter (where status = 'EXPIRED') as timed_out
               from public.ride_offers where offered_at >= d0 and offered_at < d1),
  money as (select count(*) as n, coalesce(sum(est_miles), 0) as miles,
                   coalesce(sum(fare_cents + coalesce(tip_cents, 0) + coalesce(post_tip_cents, 0) - coalesce(credit_cents, 0)), 0) as paid,
                   coalesce(sum(coalesce(tip_cents, 0) + coalesce(post_tip_cents, 0)), 0) as tips,
                   coalesce(sum(platform_profit_cents), 0) as fee,
                   coalesce(sum(credit_cents), 0) as credits,
                   coalesce(sum(insurance_fee_cents), 0) as ins,
                   coalesce(sum(processing_fee_cents + coalesce(tip_fee_cents, 0) + coalesce(post_tip_fee_cents, 0)), 0) as cards,
                   coalesce(sum(driver_payout_cents + coalesce(tip_cents, 0) + coalesce(post_tip_cents, 0)
                                - coalesce(tip_fee_cents, 0) - coalesce(post_tip_fee_cents, 0)), 0) as drv,
                   round(avg(fare_cents)) as avg_fare,
                   count(distinct rider_id) as riders, count(distinct driver_id) as drivers
              from done),
  repeat as (select count(distinct d.rider_id) as n from done d
              where exists (select 1 from public.trips p where p.rider_id = d.rider_id and p.status = 'COMPLETED'
                              and p.completed_at < d0))
  update public.metrics_daily m set
    new_riders = (select count(*) from public.profiles p where p.created_at >= d0 and p.created_at < d1
                   and not exists (select 1 from public.driver_profiles dp where dp.user_id = p.id)),
    new_drivers = (select count(*) from public.driver_profiles where created_at >= d0 and created_at < d1),
    drivers_approved = (select count(*) from public.driver_profiles where approved_at >= d0 and approved_at < d1),
    waitlist_signups = (select count(*) from public.market_waitlist where created_at >= d0 and created_at < d1),
    requests = (select count(*) from req),
    requests_filled = (select count(*) from req where filled),
    requests_unfilled = (select count(*) from req where not filled and (status in ('EXPIRED', 'CANCELLED') or expires_at < now())),
    fill_rate_pct = (select round(100.0 * count(*) filter (where filled) / nullif(count(*), 0), 1) from req),
    median_seconds_to_accept = (select round(percentile_cont(0.5) within group (order by secs)) from acc),
    median_minutes_to_pickup = (select round((percentile_cont(0.5) within group (order by pick_min))::numeric, 1) from acc where pick_min is not null),
    offers_made = (select made from offers), offers_passed = (select passed from offers), offers_timed_out = (select timed_out from offers),
    trips_completed = (select n from money),
    trips_cancelled = (select count(*) from canc),
    trip_miles = (select miles from money),
    avg_fare_cents = (select avg_fare from money),
    rider_paid_cents = (select paid from money) + (select coalesce(sum(cancellation_fee_cents), 0) from canc),
    tips_cents = (select tips from money),
    cruz_fee_cents = (select fee from money),
    points_credit_cents = (select credits from money),
    driver_rewards_cents = (select c from rewards),
    cruz_net_cents = (select fee - credits from money) - (select c from rewards),
    insurance_cents = (select ins from money),
    card_fees_cents = (select cards from money),
    cancel_fees_cents = (select coalesce(sum(cancellation_fee_cents), 0) from canc),
    driver_earnings_cents = (select drv from money) + (select coalesce(sum(cancellation_fee_cents), 0) from canc),
    active_riders = (select riders from money),
    repeat_riders = (select n from repeat),
    active_drivers = (select drivers from money),
    driver_online_hours = (select round(hrs::numeric, 1) from online),
    driver_earnings_per_online_hour_cents = (select round(((select drv from money) + (select coalesce(sum(cancellation_fee_cents), 0) from canc))
                                                    / nullif(hrs, 0)) from online),
    avg_rating = (select round(avg(stars), 2) from public.trip_ratings where created_at >= d0 and created_at < d1),
    members_active = (select count(distinct s.user_id) from public.subscriptions s join public.subscription_plans p on p.id = s.plan_id
                       where p.audience = 'DRIVER' and s.status in ('active', 'trialing') and s.created_at < d1
                         and (s.current_period_end is null or s.current_period_end > d0)),
    updated_at = now()
   where m.day = p_day;
end $$;

-- Refresh today and yesterday (Indiana time).
create function public.capture_recent_metrics() returns void
language plpgsql security definer set search_path = public as $$
declare v_today date := (now() at time zone 'America/Indiana/Indianapolis')::date;
begin
  perform public.capture_metrics(v_today - 1);
  perform public.capture_metrics(v_today);
end $$;

-- Last p_days next to the p_days before them, plus all-time totals.
create function public.kpi_summary(p_days integer default 7) returns jsonb
language sql stable security definer set search_path = public as $$
  with today as (select (now() at time zone 'America/Indiana/Indianapolis')::date as d),
  win as (
    select case when m.day > t.d - p_days then 'this' else 'prev' end as w, m.*
      from public.metrics_daily m, today t
     where m.day > t.d - 2 * p_days and m.day <= t.d),
  agg as (
    select w, jsonb_build_object(
      'requests', sum(requests), 'fill_rate_pct', round(100.0 * sum(requests_filled) / nullif(sum(requests), 0), 1),
      'trips_completed', sum(trips_completed), 'trip_miles', sum(trip_miles),
      'rider_paid', round(sum(rider_paid_cents) / 100.0, 2), 'tips', round(sum(tips_cents) / 100.0, 2),
      'driver_earnings', round(sum(driver_earnings_cents) / 100.0, 2),
      'driver_earnings_per_online_hour', round(sum(driver_earnings_cents) / 100.0 / nullif(sum(driver_online_hours), 0), 2),
      'cruz_fee', round(sum(cruz_fee_cents) / 100.0, 2), 'cruz_net', round(sum(cruz_net_cents) / 100.0, 2),
      'new_riders', sum(new_riders), 'new_drivers', sum(new_drivers), 'drivers_approved', sum(drivers_approved),
      'repeat_riders', sum(repeat_riders), 'driver_online_hours', sum(driver_online_hours),
      'median_seconds_to_accept', percentile_cont(0.5) within group (order by median_seconds_to_accept),
      'avg_rating', round(avg(avg_rating), 2), 'members_active', max(members_active)) as k
      from win group by w)
  select jsonb_build_object(
    'days', p_days,
    'this_period', coalesce((select k from agg where w = 'this'), '{}'::jsonb),
    'previous_period', coalesce((select k from agg where w = 'prev'), '{}'::jsonb),
    'all_time', (select jsonb_build_object(
        'riders', (select count(*) from public.profiles p where not exists (select 1 from public.driver_profiles dp where dp.user_id = p.id)),
        'drivers_approved', (select count(*) from public.driver_profiles where status = 'APPROVED'),
        'trips_completed', (select count(*) from public.trips where status = 'COMPLETED'),
        'riders_with_2plus_rides', (select count(*) from (select rider_id from public.trips where status = 'COMPLETED'
                                                           group by rider_id having count(*) >= 2) x),
        'cruz_net', (select round(sum(cruz_net_cents) / 100.0, 2) from public.metrics_daily))))
$$;

do $$
begin
  if to_regnamespace('cron') is not null then
    perform cron.unschedule(jobid) from cron.job where jobname = 'capture-metrics';
    perform cron.schedule('capture-metrics', '7 * * * *', 'select public.capture_recent_metrics()');
  end if;
end $$;

revoke execute on function public.capture_metrics(date), public.capture_recent_metrics(), public.kpi_summary(integer)
  from public, anon, authenticated;
grant execute on function public.capture_metrics(date), public.capture_recent_metrics(), public.kpi_summary(integer) to service_role;
