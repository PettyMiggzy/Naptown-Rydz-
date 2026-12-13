-- Crüz Points: riders earn points on every paid ride and spend them as ride credit.
--
--   earn   -> a completed trip's fare is captured: +points_per_ride (default 50, i.e. 50¢ of the $3 fee)
--   redeem -> the rider applies credit to an open request in steps of points_redeem_step
--             (default 500 points = $5). 1 point = 1 cent. The points are HELD on the request and
--             POSTED (spent) when the trip's fare is captured. A cancelled or expired request
--             releases them.
--   expire -> a rider with no earned or spent points for points_expire_after_days loses the balance.
--
-- Credit lowers what the rider's card is charged at drop-off; the hold is still the full fare, so
-- cancellation and no-show fees always fit inside it. The driver's payout never changes: when the
-- credit is larger than Crüz's share of the charge, the payment worker tops the driver up with a
-- transfer from the platform balance. A card charge must be at least 50¢, so credit can cover the
-- whole fare except that minimum.
--
-- Also fixes the card hold for pre-tips: the hold now covers fare + pre-tip, which the capture
-- already charged (capturing more than the hold fails at Stripe).

alter table public.platform_config
  add column points_per_ride integer not null default 50 check (points_per_ride >= 0),
  add column points_redeem_step integer not null default 500 check (points_redeem_step > 0),
  add column points_expire_after_days integer not null default 365 check (points_expire_after_days > 0);

alter table public.ride_requests
  add column credit_cents integer not null default 0 check (credit_cents >= 0),
  add constraint ride_requests_credit_fits check (credit_cents = 0 or credit_cents <= bid_cents + tip_cents - 50);
alter table public.trips
  add column credit_cents integer not null default 0 check (credit_cents >= 0);

create type public.points_kind as enum ('EARN', 'REDEEM', 'EXPIRE', 'ADJUST');

create table public.rider_points (
  id bigint generated always as identity primary key,
  rider_id uuid not null references public.profiles (id),
  kind public.points_kind not null,
  points integer not null,
  request_id uuid references public.ride_requests (id),
  trip_id uuid references public.trips (id),
  status text not null default 'POSTED' check (status in ('HELD', 'POSTED')),
  note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (case kind when 'EARN' then points > 0 when 'ADJUST' then points <> 0 else points < 0 end),
  check (kind <> 'REDEEM' or request_id is not null),
  check (status = 'POSTED' or kind = 'REDEEM')
);
create unique index rider_points_one_earn_per_trip on public.rider_points (trip_id) where kind = 'EARN';
create unique index rider_points_one_redeem_per_request on public.rider_points (request_id) where kind = 'REDEEM';
create index rider_points_rider_idx on public.rider_points (rider_id, created_at desc);

alter table public.rider_points enable row level security;
revoke all on public.rider_points from anon, authenticated;
grant select on public.rider_points to authenticated;
create policy "own points" on public.rider_points for select to authenticated using (rider_id = auth.uid());

-- ---------------------------------------------------------------------------------------------
-- Balance
-- ---------------------------------------------------------------------------------------------

-- Spendable points: everything posted, minus holds on live requests. A hold on a request that
-- lapsed unclaimed (expiry is lazy) is free again; marking the request EXPIRED deletes it.
create function public._points_balance(p_rider uuid) returns integer
language sql stable security definer set search_path = public as $$
  select coalesce(sum(p.points), 0)::int
    from public.rider_points p
    left join public.ride_requests r on r.id = p.request_id
   where p.rider_id = p_rider
     and not (p.status = 'HELD' and r.status = 'OPEN' and r.expires_at <= now())
$$;

create function public.my_points() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_uid uuid := public._uid();
  c public.platform_config := public._cfg();
begin
  return jsonb_build_object(
    'balance', public._points_balance(v_uid),
    'held', coalesce((select -sum(points) from public.rider_points where rider_id = v_uid and status = 'HELD'), 0),
    'points_per_ride', c.points_per_ride,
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
-- Redeem
-- ---------------------------------------------------------------------------------------------

-- Set the credit on the rider's open request (0 removes it). Re-choosing replaces the hold.
create function public.apply_ride_credit(p_request_id uuid, p_credit_cents integer) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := public._uid();
  r public.ride_requests;
  c public.platform_config;
  v_available integer;
begin
  perform pg_advisory_xact_lock(hashtext('cruz-points:' || v_uid::text));
  select * into r from public.ride_requests
   where id = p_request_id and rider_id = v_uid and status = 'OPEN' and expires_at > now() for update;
  if not found then perform public._fail('REQUEST_NOT_OPEN'); end if;
  c := public._cfg(r.market_id);
  if p_credit_cents is null or p_credit_cents < 0 or p_credit_cents % c.points_redeem_step <> 0 then
    perform public._fail('INVALID_CREDIT', c.points_redeem_step::text);
  end if;
  -- Points already held on this request are available to re-choose.
  v_available := public._points_balance(v_uid)
    + coalesce((select -points from public.rider_points where request_id = r.id and kind = 'REDEEM' and status = 'HELD'), 0);
  if p_credit_cents > v_available then perform public._fail('NOT_ENOUGH_POINTS', v_available::text); end if;
  if p_credit_cents > 0 and p_credit_cents > r.bid_cents + r.tip_cents - 50 then
    perform public._fail('CREDIT_EXCEEDS_FARE', (r.bid_cents + r.tip_cents - 50)::text);
  end if;

  delete from public.rider_points where request_id = r.id and kind = 'REDEEM' and status = 'HELD';
  if p_credit_cents > 0 then
    insert into public.rider_points (rider_id, kind, points, request_id, status, note)
    values (v_uid, 'REDEEM', -p_credit_cents, r.id, 'HELD', 'Ride credit');
  end if;
  update public.ride_requests set credit_cents = p_credit_cents where id = r.id;
  return jsonb_build_object('credit_cents', p_credit_cents, 'balance', public._points_balance(v_uid));
end $$;

-- A cancelled or expired request gives its held points back.
create function public._release_request_credit() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status in ('CANCELLED', 'EXPIRED') and old.status is distinct from new.status then
    delete from public.rider_points where request_id = new.id and kind = 'REDEEM' and status = 'HELD';
    new.credit_cents := 0;
  end if;
  return new;
end $$;

create trigger ride_requests_release_credit before update of status on public.ride_requests
  for each row execute function public._release_request_credit();

-- The trip carries the request's credit as it stood when a driver accepted.
create function public._trip_copy_credit() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  new.credit_cents := coalesce((select credit_cents from public.ride_requests where id = new.request_id), 0);
  return new;
end $$;

create trigger trips_copy_credit before insert on public.trips
  for each row execute function public._trip_copy_credit();

-- ---------------------------------------------------------------------------------------------
-- Earn and spend, once the fare is actually captured
-- ---------------------------------------------------------------------------------------------

create function public._points_on_capture() returns trigger
language plpgsql security definer set search_path = public as $$
declare c public.platform_config := public._cfg(new.market_id);
begin
  if new.payment_status = 'CAPTURED' and old.payment_status is distinct from 'CAPTURED' and new.status = 'COMPLETED' then
    update public.rider_points set status = 'POSTED', trip_id = new.id, updated_at = now()
     where request_id = new.request_id and kind = 'REDEEM' and status = 'HELD';
    if c.points_per_ride > 0 then
      insert into public.rider_points (rider_id, kind, points, trip_id, note)
      values (new.rider_id, 'EARN', c.points_per_ride, new.id, 'Ride completed')
      on conflict do nothing;
    end if;
  end if;
  return new;
end $$;

create trigger trips_points_on_capture after update of payment_status on public.trips
  for each row execute function public._points_on_capture();

-- Receipts show the credit and the lower card total.
create function public._receipt_points_credit() returns trigger
language plpgsql security definer set search_path = public as $$
declare t public.trips;
begin
  select * into t from public.trips where id = new.trip_id;
  if t.status = 'COMPLETED' and t.credit_cents > 0 then
    new.total_cents := new.total_cents - t.credit_cents;
    new.line_items := jsonb_set(new.line_items, '{items}',
      coalesce(new.line_items -> 'items', '[]'::jsonb)
      || jsonb_build_array(jsonb_build_object('label', 'Crüz Points credit', 'cents', -t.credit_cents)));
  end if;
  return new;
end $$;

create trigger receipts_points_credit before insert on public.receipts
  for each row execute function public._receipt_points_credit();

-- ---------------------------------------------------------------------------------------------
-- Expiry (pg_cron, daily)
-- ---------------------------------------------------------------------------------------------

create function public.expire_inactive_points() returns integer
language plpgsql security definer set search_path = public as $$
declare
  c public.platform_config := public._cfg();
  v_count integer := 0;
  rec record;
begin
  for rec in
    select rider_id, sum(points)::int as bal
      from public.rider_points
     group by rider_id
    having sum(points) > 0
       and coalesce(max(created_at) filter (where kind in ('EARN', 'REDEEM')), min(created_at))
           < now() - make_interval(days => c.points_expire_after_days)
  loop
    insert into public.rider_points (rider_id, kind, points, note)
    values (rec.rider_id, 'EXPIRE', -rec.bal, 'Expired after ' || c.points_expire_after_days || ' days without rides');
    v_count := v_count + 1;
  end loop;
  return v_count;
end $$;

-- ---------------------------------------------------------------------------------------------
-- Payment worker context: hold covers fare + pre-tip; capture subtracts the credit.
-- ---------------------------------------------------------------------------------------------

create or replace function public._payment_job_context(p_job_id bigint) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'job_id', j.id, 'action', j.action, 'trip_id', j.trip_id, 'credit_id', j.credit_id,
    'trip_status', t.status, 'payment_status', t.payment_status, 'payment_intent_id', t.payment_intent_id,
    'fare_cents', t.fare_cents,
    -- The card hold: fare plus any pre-tip (both are captured from it at drop-off).
    'authorize_cents', t.fare_cents + t.tip_cents,
    -- What the driver receives from the charge: payout, plus a pre-tip less any card fees on it.
    'driver_payout_cents', case when t.status = 'COMPLETED'
                                then t.driver_payout_cents + t.tip_cents - t.tip_fee_cents
                                else t.driver_payout_cents end,
    -- What to capture: the fare and pre-tip less Crüz Points credit, or only the fee on a cancelled trip.
    'capture_cents', case when t.status = 'CANCELLED' then t.cancellation_fee_cents
                          else t.fare_cents + t.tip_cents - t.credit_cents end,
    'credit_cents', case when t.status = 'CANCELLED' then 0 else t.credit_cents end,
    'tip_charge_cents', t.post_tip_cents, 'tip_fee_cents', t.post_tip_fee_cents, 'tip_status', t.post_tip_status,
    'customer_id', rp.stripe_customer_id, 'payment_method_id', rp.default_payment_method_id,
    'driver_account_id', coalesce(dp.stripe_account_id, cdp.stripe_account_id),
    'credit_amount_cents', c.amount_cents, 'credit_status', c.status, 'credit_reason', c.reason
  )
  from public.payment_jobs j
  left join public.trips t on t.id = j.trip_id
  left join public.profiles rp on rp.id = t.rider_id
  left join public.driver_profiles dp on dp.user_id = t.driver_id
  left join public.driver_credits c on c.id = j.credit_id
  left join public.driver_profiles cdp on cdp.user_id = c.driver_id
  where j.id = p_job_id
$$;

-- ---------------------------------------------------------------------------------------------
-- Privileges
-- ---------------------------------------------------------------------------------------------
revoke execute on function
  public._points_balance(uuid), public._release_request_credit(), public._trip_copy_credit(),
  public._points_on_capture(), public._receipt_points_credit(), public.expire_inactive_points(),
  public.my_points(), public.apply_ride_credit(uuid, integer), public._payment_job_context(bigint)
from public, anon, authenticated;

grant execute on function public.my_points(), public.apply_ride_credit(uuid, integer) to authenticated;
grant execute on function public.expire_inactive_points(), public._payment_job_context(bigint) to service_role;
