-- Cheaper short rides without touching driver pay.
--
-- The Crüz fee was a flat $3 on every ride. It is now 75¢ + 25¢ per estimated mile, never more
-- than platform_profit_cents ($3). A 2-mile ride pays $1.25, a 5-mile ride $2.00, 9+ miles $3.00.
-- The smallest fee ($1.25 at a 2-mile minimum-pay ride, 75¢ in theory at 0 miles) always covers
-- the 50¢ Crüz Points earn.
--
-- The suggested offer now pays the driver $1.25/mi (was $1.40) with a $1.00 bump over the floor
-- on short rides (was $1.50). The driver floor is unchanged: $4.50 per ride and $1.15 per mile.
--
-- The fee is fixed at accept time from the request's estimated miles (trips.platform_profit_cents),
-- exactly like the flat fee was, so a detour never changes what Crüz takes.

alter table public.platform_config
  add column platform_fee_base_cents integer not null default 75 check (platform_fee_base_cents >= 0),
  add column platform_fee_per_mile_cents integer not null default 25 check (platform_fee_per_mile_cents >= 0);

comment on column public.platform_config.platform_profit_cents is
  'Most Crüz takes on one ride (the fee cap). Fee = least(cap, base + per_mile x est miles).';

alter table public.platform_config
  alter column driver_suggested_per_mile_cents set default 125,
  alter column suggested_min_bump_cents set default 100;
update public.platform_config set driver_suggested_per_mile_cents = 125, suggested_min_bump_cents = 100;

-- The Crüz fee for a ride of p_miles (estimated) in a market.
create function public.platform_fee_cents(p_miles numeric, p_market text default null) returns integer
language sql stable security definer set search_path = public as $$
  select least(c.platform_profit_cents,
               c.platform_fee_base_cents + ceil(greatest(0, p_miles) * c.platform_fee_per_mile_cents - 0.000000001)::integer)
    from public._cfg(p_market) c
$$;

create or replace function public.min_bid_floor_cents(p_est_miles numeric, p_market text default null) returns integer
language sql stable security definer set search_path = public as $$
  select public.gross_up_cents(public.driver_floor_pay_cents(p_est_miles, p_market)
                               + public.insurance_fee_cents(p_est_miles, p_market)
                               + public.platform_fee_cents(p_est_miles, p_market))
$$;

create or replace function public.suggested_bid_cents(p_est_miles numeric, p_market text default null) returns integer
language sql stable security definer set search_path = public as $$
  select public.gross_up_cents(
           greatest(public.driver_floor_pay_cents(p_est_miles, p_market) + c.suggested_min_bump_cents,
                    ceil(p_est_miles * c.driver_suggested_per_mile_cents - 0.000000001)::integer)
           + public.insurance_fee_cents(p_est_miles, p_market) + public.platform_fee_cents(p_est_miles, p_market))
    from public._cfg(p_market) c
$$;

create or replace function public.fare_breakdown(p_fare_cents integer, p_billable_miles numeric, p_market text default null)
returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'fare_cents', p_fare_cents,
    'processing_fee_cents', public.processing_fee_cents(p_fare_cents),
    'insurance_fee_cents', public.insurance_fee_cents(p_billable_miles, p_market),
    'platform_profit_cents', public.platform_fee_cents(p_billable_miles, p_market),
    'driver_net_cents', greatest(0, p_fare_cents - public.processing_fee_cents(p_fare_cents)
                                     - public.insurance_fee_cents(p_billable_miles, p_market)
                                     - public.platform_fee_cents(p_billable_miles, p_market)))
$$;

-- accept_ride_request stores c.platform_profit_cents on the trip. Rather than rewrite that long
-- function, a BEFORE INSERT trigger sets the trip's fee from the request's estimated miles.
create function public._trip_set_platform_fee() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  new.platform_profit_cents := public.platform_fee_cents(
    (select est_miles from public.ride_requests where id = new.request_id), new.market_id);
  return new;
end $$;

create trigger trips_set_platform_fee before insert on public.trips
  for each row execute function public._trip_set_platform_fee();

revoke execute on function public.platform_fee_cents(numeric, text), public._trip_set_platform_fee()
  from public, anon, authenticated;
grant execute on function public.platform_fee_cents(numeric, text) to authenticated, service_role;
