-- The ride board showed each driver's take-home through fare_breakdown(bid, trip + pickup miles),
-- which now would charge the distance-based Crüz fee on the pickup leg too. The trip's fee is fixed
-- on the estimated trip miles (see 20261213000012), so the board computes the net the same way the
-- trip will: card processing on the fare, insurance on trip + pickup miles, fee on trip miles.

create or replace function public.ride_board(p_lat double precision default null, p_lng double precision default null)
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
    select x.*,
           -- Insurance covers the pickup leg too; the Crüz fee is fixed on the trip's estimated miles.
           greatest(0, x.bid_cents - public.processing_fee_cents(x.bid_cents)
                       - public.insurance_fee_cents(x.est_miles + x.pick_mi, v_market)
                       - public.platform_fee_cents(x.est_miles, v_market)) as net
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
         -- Net includes a pre-tip: that is what the driver actually takes home.
         (b.net + b.tip_cents - public._tip_fee_cents(b.tip_cents, false, v_market))::integer,
         round((b.net + b.tip_cents - public._tip_fee_cents(b.tip_cents, false, v_market))::numeric
               / 100 / nullif(b.est_miles + b.pick_mi, 0), 2),
         v_online and cardinality(v_blockers) = 0 and b.pick_mi <= c.accept_radius_miles,
         round(greatest(0, b.pick_mi - c.accept_radius_miles), 1),
         b.seats, p.rider_rating_avg, b.expires_at
    from board b
    join public.profiles p on p.id = b.rider_id
   order by (b.pick_mi <= c.accept_radius_miles) desc, b.pick_mi
   limit 100;
end $$;
