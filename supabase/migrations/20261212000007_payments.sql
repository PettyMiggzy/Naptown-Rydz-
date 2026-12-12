-- trip payments (Stripe Connect destination charges).
--
--   accept   -> AUTHORIZE job: manual-capture PaymentIntent on the rider's saved card,
--               transfer_data.destination = driver's Express account
--   complete -> CAPTURE job: capture the fare; application fee = fare - driver payout
--   cancel   -> CANCEL job: release the hold, or CAPTURE just the cancellation/no-show fee
--   credit   -> PAY_CREDIT job: Stripe transfer from platform balance (e.g. screening credit)
--
-- The database never calls Stripe. It writes jobs to an outbox (payment_jobs); the
-- payment-worker Edge Function claims them, calls Stripe with per-job idempotency keys and
-- reports back. Jobs retry with backoff, so Stripe outages delay money but never lose it.

alter table public.platform_config
  add column require_rider_payment_method boolean not null default true,
  add column require_authorized_payment_to_start boolean not null default true;

alter table public.profiles
  add column default_payment_method_id text,
  add column payment_method_summary text;          -- e.g. 'visa •••• 4242' for display

create type public.payment_job_action as enum ('AUTHORIZE', 'CAPTURE', 'CANCEL', 'PAY_CREDIT', 'TIP');

create table public.payment_jobs (
  id bigint generated always as identity primary key,
  action public.payment_job_action not null,
  trip_id uuid references public.trips (id),
  credit_id uuid references public.driver_credits (id),
  status text not null default 'PENDING' check (status in ('PENDING', 'RUNNING', 'DONE', 'FAILED')),
  attempts integer not null default 0,
  last_error text,
  run_after timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((action = 'PAY_CREDIT') = (credit_id is not null)),
  check ((action = 'PAY_CREDIT') = (trip_id is null))
);
create unique index payment_jobs_one_per_trip_action on public.payment_jobs (trip_id, action) where trip_id is not null;
create unique index payment_jobs_one_per_credit on public.payment_jobs (credit_id) where credit_id is not null;
create index payment_jobs_due_idx on public.payment_jobs (run_after) where status in ('PENDING', 'RUNNING');

alter table public.payment_jobs enable row level security;   -- no policies: service role only
revoke all on public.payment_jobs from anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Enqueueing (triggers)
-- ---------------------------------------------------------------------------------------------

create function public._enqueue_trip_payment_jobs() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    insert into public.payment_jobs (action, trip_id) values ('AUTHORIZE', new.id) on conflict do nothing;
  elsif new.status = 'COMPLETED' and old.status is distinct from 'COMPLETED' then
    insert into public.payment_jobs (action, trip_id) values ('CAPTURE', new.id) on conflict do nothing;
  elsif new.status = 'CANCELLED' and old.status is distinct from 'CANCELLED' then
    insert into public.payment_jobs (action, trip_id)
    values (case when new.cancellation_fee_cents > 0 then 'CAPTURE'::public.payment_job_action
                 else 'CANCEL'::public.payment_job_action end, new.id)
    on conflict do nothing;
  end if;
  return new;
end $$;

create trigger trips_payment_jobs after insert or update of status on public.trips
  for each row execute function public._enqueue_trip_payment_jobs();

create function public._enqueue_credit_payment_job() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.payment_jobs (action, credit_id) values ('PAY_CREDIT', new.id) on conflict do nothing;
  return new;
end $$;

create trigger driver_credits_payment_job after insert on public.driver_credits
  for each row when (new.status = 'PENDING') execute function public._enqueue_credit_payment_job();

-- ---------------------------------------------------------------------------------------------
-- Gates
-- ---------------------------------------------------------------------------------------------

-- Riders need a saved card before posting a request.
create function public._require_payment_method() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if (public._cfg()).require_rider_payment_method
     and (select default_payment_method_id from public.profiles where id = new.rider_id) is null then
    perform public._fail('PAYMENT_METHOD_REQUIRED');
  end if;
  return new;
end $$;

create trigger ride_requests_payment_method before insert on public.ride_requests
  for each row execute function public._require_payment_method();

-- No ride starts (Period 3) without a successful hold on the rider's card.
create function public._require_authorized_payment() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'IN_PROGRESS' and old.status is distinct from 'IN_PROGRESS'
     and (public._cfg()).require_authorized_payment_to_start
     and new.payment_status <> 'AUTHORIZED' then
    perform public._fail('PAYMENT_NOT_AUTHORIZED');
  end if;
  return new;
end $$;

create trigger trips_require_authorized_payment before update of status on public.trips
  for each row execute function public._require_authorized_payment();

-- ---------------------------------------------------------------------------------------------
-- Worker interface (service role only)
-- ---------------------------------------------------------------------------------------------

-- Claim due jobs. RUNNING jobs older than 5 minutes are treated as abandoned and re-claimed;
-- Stripe idempotency keys make the re-run safe.
create function public._claim_payment_jobs(p_limit integer default 20) returns setof public.payment_jobs
language sql security definer set search_path = public as $$
  update public.payment_jobs j
     set status = 'RUNNING', attempts = j.attempts + 1, updated_at = now()
   where j.id in (
     select id from public.payment_jobs
      where (status = 'PENDING' and run_after <= now())
         or (status = 'RUNNING' and updated_at < now() - interval '5 minutes')
      order by id
      for update skip locked
      limit p_limit)
  returning j.*
$$;

create function public._complete_payment_job(p_job_id bigint, p_ok boolean, p_error text default null,
                                             p_retry boolean default true)
returns void
language plpgsql security definer set search_path = public as $$
declare j public.payment_jobs;
begin
  select * into j from public.payment_jobs where id = p_job_id for update;
  if p_ok then
    update public.payment_jobs set status = 'DONE', last_error = null, updated_at = now() where id = p_job_id;
  elsif p_retry and j.attempts < 10 then
    -- 1, 2, 4 ... minutes, capped at 1 hour
    update public.payment_jobs
       set status = 'PENDING', last_error = left(p_error, 1000), updated_at = now(),
           run_after = now() + least(interval '1 hour', interval '1 minute' * power(2, j.attempts - 1))
     where id = p_job_id;
  else
    update public.payment_jobs set status = 'FAILED', last_error = left(p_error, 1000), updated_at = now()
     where id = p_job_id;
  end if;
end $$;

-- Everything a job needs, in one call.
create function public._payment_job_context(p_job_id bigint) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'job_id', j.id, 'action', j.action, 'trip_id', j.trip_id, 'credit_id', j.credit_id,
    'trip_status', t.status, 'payment_status', t.payment_status, 'payment_intent_id', t.payment_intent_id,
    'fare_cents', t.fare_cents,
    -- What the driver receives from the charge: payout, plus a pre-tip less any card fees on it.
    'driver_payout_cents', case when t.status = 'COMPLETED'
                                then t.driver_payout_cents + t.tip_cents - t.tip_fee_cents
                                else t.driver_payout_cents end,
    -- What to capture: the fare, or only the fee on a cancelled trip.
    -- (a completed trip's pre-tip rides on the same charge)
    'capture_cents', case when t.status = 'CANCELLED' then t.cancellation_fee_cents else t.fare_cents + t.tip_cents end,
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

-- Record a PaymentIntent outcome. Returns the trip's current status so the worker can release
-- a hold that landed after the trip was cancelled.
create function public._record_trip_payment(p_trip_id uuid, p_payment_intent_id text,
                                            p_status public.payment_status)
returns public.trip_status
language plpgsql security definer set search_path = public as $$
declare v_status public.trip_status;
begin
  update public.trips
     set payment_intent_id = coalesce(payment_intent_id, p_payment_intent_id),
         payment_status = case
           -- never move backwards from a final state
           when payment_status in ('CAPTURED', 'CANCELED') then payment_status
           -- a hold that lands on an already-finished trip keeps the finish state's intent
           when p_status = 'AUTHORIZED' and status = 'COMPLETED' then 'CAPTURE_PENDING'::public.payment_status
           else p_status end
   where id = p_trip_id
  returning status into v_status;
  return v_status;
end $$;

-- The rider's card was declined (or needs 3-D Secure, which can't happen off-session).
-- Before pickup: cancel the trip and tell both sides. After pickup this can't happen because
-- IN_PROGRESS requires an authorized payment.
create function public._payment_authorization_failed(p_trip_id uuid, p_reason text) returns void
language plpgsql security definer set search_path = public as $$
declare t public.trips;
begin
  select * into t from public.trips where id = p_trip_id for update;
  if not found then return; end if;
  update public.trips set payment_status = 'FAILED' where id = t.id;
  if t.status in ('ACCEPTED', 'ARRIVED_AT_PICKUP') then
    update public.trips
       set status = 'CANCELLED', cancelled_at = now(), cancel_kind = 'PAYMENT_FAILED',
           cancel_reason = 'PAYMENT_FAILED: ' || coalesce(p_reason, 'unknown')
     where id = t.id;
    update public.ride_requests set status = 'CANCELLED' where id = t.request_id;
    perform public._close_trip(t.id);
  end if;
end $$;

create function public._record_trip_tip(p_trip_id uuid, p_payment_intent_id text, p_status text) returns void
language plpgsql security definer set search_path = public as $$
begin
  update public.trips
     set post_tip_status = p_status, post_tip_payment_intent_id = coalesce(p_payment_intent_id, post_tip_payment_intent_id)
   where id = p_trip_id and post_tip_status is distinct from 'PAID';
end $$;

create function public._set_rider_payment_method(p_user uuid, p_payment_method_id text, p_summary text)
returns void
language plpgsql security definer set search_path = public as $$
begin
  update public.profiles set default_payment_method_id = p_payment_method_id, payment_method_summary = p_summary
   where id = p_user;
end $$;

create function public._set_driver_stripe_account(p_user uuid, p_account_id text) returns void
language plpgsql security definer set search_path = public as $$
begin
  update public.driver_profiles set stripe_account_id = p_account_id
   where user_id = p_user and (stripe_account_id is null or stripe_account_id = p_account_id);
  if not found then perform public._fail('STRIPE_ACCOUNT_CONFLICT'); end if;
end $$;

-- From the account.updated webhook. Drivers can only go online once Stripe can pay them.
create function public._set_payouts_enabled(p_account_id text, p_enabled boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  update public.driver_profiles set payouts_enabled = p_enabled where stripe_account_id = p_account_id;
end $$;

-- ---------------------------------------------------------------------------------------------
-- Privileges
-- ---------------------------------------------------------------------------------------------
revoke execute on function
  public._enqueue_trip_payment_jobs(), public._enqueue_credit_payment_job(),
  public._require_payment_method(), public._require_authorized_payment(),
  public._claim_payment_jobs(integer), public._complete_payment_job(bigint, boolean, text, boolean),
  public._payment_job_context(bigint), public._record_trip_payment(uuid, text, public.payment_status),
  public._payment_authorization_failed(uuid, text), public._set_rider_payment_method(uuid, text, text),
  public._set_driver_stripe_account(uuid, text), public._set_payouts_enabled(text, boolean),
  public._record_trip_tip(uuid, text, text)
from public, anon, authenticated;

grant execute on function
  public._claim_payment_jobs(integer), public._complete_payment_job(bigint, boolean, text, boolean),
  public._payment_job_context(bigint), public._record_trip_payment(uuid, text, public.payment_status),
  public._payment_authorization_failed(uuid, text), public._set_rider_payment_method(uuid, text, text),
  public._set_driver_stripe_account(uuid, text), public._set_payouts_enabled(text, boolean),
  public._record_trip_tip(uuid, text, text), public._mark_credit_paid(uuid, text)
to service_role;

