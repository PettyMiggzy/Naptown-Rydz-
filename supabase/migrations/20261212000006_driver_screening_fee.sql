-- driver-paid background screening.
-- Flow: driver uploads license/insurance/registration (free) -> pays the screening fee via
-- Stripe -> the stripe-webhook Edge Function marks it paid and sends the Checkr invitation ->
-- the checkr-webhook Edge Function records the result. Optional: the fee is credited back to
-- the driver after N completed rides (paid as a separate Stripe transfer). Fee, credit and
-- Checkr package can differ per state via markets.config_overrides.

alter table public.platform_config
  add column screening_fee_cents integer not null default 4500 check (screening_fee_cents >= 0),
  -- 0 disables the credit-back.
  add column screening_credit_after_rides integer not null default 10 check (screening_credit_after_rides >= 0),
  add column checkr_package text not null default 'driver_pro';   -- set to your Checkr package slug

alter table public.driver_profiles
  add column screening_fee_paid_at timestamptz,
  add column screening_fee_cents integer,
  add column screening_payment_intent_id text unique,
  add column checkr_invitation_id text,
  add column checkr_invitation_url text;

-- Money the platform owes a driver outside of a trip's own payout (bonuses, fee credits).
create table public.driver_credits (
  id uuid primary key default gen_random_uuid(),
  driver_id uuid not null references public.driver_profiles (user_id) on delete cascade,
  kind text not null check (kind in ('SCREENING_FEE_CREDIT', 'BONUS', 'ADJUSTMENT')),
  amount_cents integer not null check (amount_cents > 0),
  reason text,
  trip_id uuid references public.trips (id),
  status text not null default 'PENDING' check (status in ('PENDING', 'PAID', 'VOID')),
  stripe_transfer_id text unique,
  created_at timestamptz not null default now(),
  paid_at timestamptz
);
create unique index driver_credits_one_screening_credit on public.driver_credits (driver_id)
  where kind = 'SCREENING_FEE_CREDIT';
create index driver_credits_pending_idx on public.driver_credits (created_at) where status = 'PENDING';

alter table public.driver_credits enable row level security;
revoke all on public.driver_credits from anon, authenticated;
grant select on public.driver_credits to authenticated;
create policy "own credits" on public.driver_credits for select to authenticated using (driver_id = auth.uid());

-- What still has to happen before the driver can pay for / start screening.
create function public._screening_prereqs(p_driver uuid) returns text[]
language plpgsql stable security definer set search_path = public as $$
declare
  issues text[] := '{}';
  have public.document_kind[];
  v_market text := (select home_market_id from public.driver_profiles where user_id = p_driver);
begin
  -- Don't take a screening fee from drivers in states we haven't launched (reports also go stale).
  if not exists (select 1 from public.markets where id = v_market and status = 'LIVE') then
    issues := array_append(issues, 'MARKET_NOT_LIVE');
  end if;
  select coalesce(array_agg(distinct kind), '{}') into have
    from public.driver_documents
   where driver_id = p_driver and status <> 'REJECTED';
  if not ('DRIVERS_LICENSE' = any(have)) then issues := array_append(issues, 'UPLOAD_DRIVERS_LICENSE'); end if;
  if (public._cfg(v_market)).require_personal_insurance and not ('PERSONAL_AUTO_INSURANCE' = any(have)) then
    issues := array_append(issues, 'UPLOAD_PERSONAL_AUTO_INSURANCE'); end if;
  if not ('VEHICLE_REGISTRATION' = any(have)) then issues := array_append(issues, 'UPLOAD_VEHICLE_REGISTRATION'); end if;
  if not exists (select 1 from public.vehicles where driver_id = p_driver and is_active) then
    issues := array_append(issues, 'ADD_VEHICLE'); end if;
  if not exists (select 1 from public.driver_profiles where user_id = p_driver and drug_policy_acknowledged_at is not null) then
    issues := array_append(issues, 'ACKNOWLEDGE_DRUG_POLICY'); end if;
  return issues;
end $$;

-- For the onboarding screen.
create function public.screening_status() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_uid uuid := public._uid();
  d public.driver_profiles;
  c public.platform_config;
begin
  select * into d from public.driver_profiles where user_id = v_uid;
  if not found then perform public._fail('NOT_A_DRIVER'); end if;
  c := public._cfg(d.home_market_id);
  return jsonb_build_object(
    'fee_cents', c.screening_fee_cents,
    'credit_after_rides', c.screening_credit_after_rides,
    'prerequisites', to_jsonb(public._screening_prereqs(v_uid)),
    'paid', d.screening_fee_paid_at is not null,
    'background_check_status', d.background_check_status,
    'invitation_url', d.checkr_invitation_url,
    'market_id', d.home_market_id,
    'completed_rides', (select count(*) from public.trips where driver_id = v_uid and status = 'COMPLETED')
  );
end $$;

-- ---- Service-role only (called by Edge Functions) --------------------------------------------

-- Idempotent. Returns true only the first time, so the webhook triggers Checkr exactly once.
create function public._mark_screening_paid(p_driver uuid, p_payment_intent text, p_amount_cents integer)
returns boolean
language plpgsql security definer set search_path = public as $$
begin
  update public.driver_profiles
     set screening_fee_paid_at = now(), screening_fee_cents = p_amount_cents,
         screening_payment_intent_id = p_payment_intent
   where user_id = p_driver and screening_fee_paid_at is null;
  return found;
end $$;

create function public._record_checkr_invitation(
  p_driver uuid, p_candidate_id text, p_invitation_id text, p_invitation_url text
) returns void
language plpgsql security definer set search_path = public as $$
begin
  update public.driver_profiles
     set checkr_candidate_id = p_candidate_id, checkr_invitation_id = p_invitation_id,
         checkr_invitation_url = p_invitation_url, background_check_status = 'PENDING'
   where user_id = p_driver;
end $$;

-- Maps a Checkr report outcome onto the driver. 'consider' needs human adjudication (FCRA
-- pre-adverse/adverse action process); it never auto-approves.
create function public._apply_checkr_result(p_candidate_id text, p_report_id text, p_result text)
returns uuid
language plpgsql security definer set search_path = public as $$
declare v_driver uuid;
begin
  update public.driver_profiles
     set checkr_report_id = p_report_id,
         background_checked_at = now(),
         background_check_status = case lower(p_result)
           when 'clear' then 'CLEAR'::public.background_check_status
           when 'consider' then 'CONSIDER'::public.background_check_status
           when 'suspended' then 'SUSPENDED'::public.background_check_status
           when 'failed' then 'FAILED'::public.background_check_status
           else 'PENDING'::public.background_check_status end
   where checkr_candidate_id = p_candidate_id
  returning user_id into v_driver;
  return v_driver;
end $$;

-- What the Checkr invitation needs: the package for the driver's market and its state
-- (Checkr applies state-specific reporting rules from the work location).
create function public._screening_context(p_driver uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('checkr_package', (public._cfg(d.home_market_id)).checkr_package,
                            'state_code', m.state_code, 'market_id', m.id)
    from public.driver_profiles d join public.markets m on m.id = d.home_market_id
   where d.user_id = p_driver
$$;

create function public._mark_credit_paid(p_credit uuid, p_transfer_id text) returns void
language plpgsql security definer set search_path = public as $$
begin
  update public.driver_credits set status = 'PAID', paid_at = now(), stripe_transfer_id = p_transfer_id
   where id = p_credit and status = 'PENDING';
end $$;

-- Credit the screening fee back once the driver completes enough rides.
create function public._screening_credit_trigger() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  c public.platform_config;
  d public.driver_profiles;
begin
  select * into d from public.driver_profiles where user_id = new.driver_id;
  c := public._cfg(d.home_market_id);
  if c.screening_credit_after_rides = 0 then return new; end if;
  if d.screening_fee_paid_at is null or coalesce(d.screening_fee_cents, 0) = 0 then return new; end if;
  if (select count(*) from public.trips where driver_id = new.driver_id and status = 'COMPLETED')
     >= c.screening_credit_after_rides then
    insert into public.driver_credits (driver_id, kind, amount_cents, reason, trip_id)
    values (new.driver_id, 'SCREENING_FEE_CREDIT', d.screening_fee_cents,
            format('Screening fee credited after %s completed rides', c.screening_credit_after_rides), new.id)
    on conflict do nothing;
  end if;
  return new;
end $$;

create trigger trips_screening_credit after update of status on public.trips
  for each row when (new.status = 'COMPLETED' and old.status is distinct from 'COMPLETED')
  execute function public._screening_credit_trigger();

-- ---- Privileges ---------------------------------------------------------------------------
revoke execute on function
  public._screening_prereqs(uuid),
  public.screening_status(),
  public._mark_screening_paid(uuid, text, integer),
  public._record_checkr_invitation(uuid, text, text, text),
  public._apply_checkr_result(text, text, text),
  public._screening_context(uuid),
  public._mark_credit_paid(uuid, text),
  public._screening_credit_trigger()
from public, anon, authenticated;

grant execute on function public.screening_status() to authenticated;
grant execute on function
  public._screening_prereqs(uuid),
  public._mark_screening_paid(uuid, text, integer),
  public._record_checkr_invitation(uuid, text, text, text),
  public._apply_checkr_result(text, text, text),
  public._screening_context(uuid),
  public._mark_credit_paid(uuid, text)
to service_role;

-- New tables must not inherit Supabase's default grants to anon/authenticated.
alter default privileges in schema public revoke all on tables from anon, authenticated;
alter default privileges in schema public revoke all on sequences from anon, authenticated;
