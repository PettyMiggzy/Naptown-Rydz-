-- users, driver compliance, vehicles, pricing, subscriptions.

-- Single-row platform defaults. Each market (state or city) can override any of these in
-- markets.config_overrides; public._cfg(market_id) merges the two.
create table public.platform_config (
  id boolean primary key default true check (id),
  -- Driver-first pricing. Mirrors src/core/pricing.ts.
  -- floor     = gross_up(max(driver_min, miles x driver_min_per_mile) + insurance(miles) + platform profit)
  -- suggested = gross_up(max(floor driver pay + bump, miles x suggested_per_mile) + insurance + profit)
  -- gross_up adds card processing so the platform profit is never eaten by Stripe.
  platform_profit_cents integer not null default 300 check (platform_profit_cents >= 0),
  driver_min_cents integer not null default 450 check (driver_min_cents >= 0),
  driver_min_per_mile_cents integer not null default 115 check (driver_min_per_mile_cents >= 0),
  driver_suggested_per_mile_cents integer not null default 140 check (driver_suggested_per_mile_cents >= 0),
  suggested_min_bump_cents integer not null default 150 check (suggested_min_bump_cents >= 0),
  -- Pass-through TNC insurance. PLACEHOLDER: replace with the insurer's quoted rate.
  insurance_rate_cents_per_mile numeric(8, 4) not null default 28 check (insurance_rate_cents_per_mile >= 0),
  -- Card processing estimate, in basis points + fixed (Stripe US cards: 290 bps + 30c).
  processing_fee_bps integer not null default 290 check (processing_fee_bps between 0 and 2000),
  processing_fee_fixed_cents integer not null default 30 check (processing_fee_fixed_cents >= 0),
  -- Drivers browse the whole metro but can only accept within the accept radius.
  browse_radius_miles numeric(6, 2) not null default 35 check (browse_radius_miles > 0),
  accept_radius_miles numeric(6, 2) not null default 5 check (accept_radius_miles > 0),
  ride_request_ttl_minutes integer not null default 15 check (ride_request_ttl_minutes > 0),
  -- Insurance model: true = driver must hold verified, unexpired personal auto insurance.
  require_personal_insurance boolean not null default true,
  require_identity_verification boolean not null default true,
  -- Monetization: when true, drivers need an active subscription to go online.
  driver_subscription_required boolean not null default false,
  drug_policy_version text not null default '2026-12-01',
  max_pickup_pin_attempts integer not null default 5,
  -- Driver must be this close to the pickup to mark ARRIVED_AT_PICKUP.
  arrival_radius_m integer not null default 800 check (arrival_radius_m > 0),
  -- Cancellations. Riders cancel free within the grace period, or any time the driver isn't
  -- heading to the pickup ("ghost driving"). Fees go to the driver, less card processing;
  -- the platform keeps none of them. 0 disables a fee. PLACEHOLDER amounts.
  rider_free_cancel_seconds integer not null default 120 check (rider_free_cancel_seconds >= 0),
  rider_late_cancel_fee_cents integer not null default 0 check (rider_late_cancel_fee_cents >= 0),
  no_show_wait_seconds integer not null default 300 check (no_show_wait_seconds > 0),
  no_show_fee_cents integer not null default 500 check (no_show_fee_cents >= 0),
  -- Ghost check: after this long, the driver must be at least ghost_min_progress_m closer to
  -- the pickup than when they accepted (or already within arrival_radius_m).
  ghost_check_after_seconds integer not null default 120 check (ghost_check_after_seconds > 0),
  ghost_min_progress_m integer not null default 150 check (ghost_min_progress_m >= 0),
  -- cancel_ghost_trips() (pg_cron) auto-cancels and re-posts trips stuck this long.
  ghost_auto_cancel_seconds integer not null default 300 check (ghost_auto_cancel_seconds > 0),
  -- Raising an unclaimed offer: allowed this long after posting (or the last raise), by at
  -- least the step. An expired request can be revived by raising within the revive window.
  bid_raise_after_minutes integer not null default 10 check (bid_raise_after_minutes >= 0),
  bid_raise_min_step_cents integer not null default 50 check (bid_raise_min_step_cents > 0),
  request_revive_window_minutes integer not null default 60 check (request_revive_window_minutes >= 0),
  max_bid_cents integer not null default 50000 check (max_bid_cents > 0),   -- fat-finger guard
  -- Tips: optional pre-tip (visible to drivers on the board) or a tip after the ride.
  -- Drivers keep 100% of tips unless tip_driver_pays_processing (then card fees come out of it).
  max_tip_cents integer not null default 10000 check (max_tip_cents >= 0),
  post_trip_tip_min_cents integer not null default 100 check (post_trip_tip_min_cents >= 0),
  tip_window_days integer not null default 7 check (tip_window_days >= 0),
  tip_driver_pays_processing boolean not null default false,
  updated_at timestamptz not null default now()
);
insert into public.platform_config default values;

-- Markets: where the app operates. One row per state (and per city with its own rules, e.g.
-- NYC), with a boundary for point-in-market checks. Launch: Indiana LIVE, every other state
-- WAITLIST (seeded in 0008). National by design; drivers are recruited state by state.
create type public.market_status as enum ('LIVE', 'WAITLIST', 'DISABLED');

create table public.markets (
  id text primary key,                          -- 'US-IN', or e.g. 'US-NY-NYC' for a city
  name text not null,
  state_code char(2) not null,
  kind text not null default 'STATE' check (kind in ('STATE', 'CITY')),
  priority smallint not null default 100,       -- lower wins where boundaries overlap (cities ~10)
  status public.market_status not null default 'WAITLIST',
  -- Planar lon/lat (how Census boundaries are defined): a geography would bow long straight
  -- borders such as Indiana's northern line by up to ~1 km.
  boundary extensions.geometry(MultiPolygon, 4326),
  timezone text,
  -- Per-market overrides of any platform_config column, e.g. {"accept_radius_miles": 12,
  -- "insurance_rate_cents_per_mile": 31}. Keys and types are validated on write (0004).
  config_overrides jsonb not null default '{}' check (jsonb_typeof(config_overrides) = 'object'),
  -- Statute, insurer, coverage limits, permit numbers: documentation for ops and counsel.
  compliance_notes jsonb not null default '{}',
  launched_at timestamptz,
  created_at timestamptz not null default now()
);
create index markets_boundary_idx on public.markets using gist (boundary);

create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  full_name text,
  first_name text,
  phone text,
  avatar_url text,
  stripe_customer_id text unique,
  rider_rating_avg numeric(3, 2),
  rider_rating_count integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.driver_profiles (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  -- The market whose rules the driver is approved under; they only take rides there.
  home_market_id text not null references public.markets (id),
  status public.driver_status not null default 'PENDING',
  status_reason text,
  photo_url text,

  license_number_last4 text,
  license_state text default 'IN',
  license_expires_on date,
  license_verified boolean not null default false,

  personal_insurance_expires_on date,
  personal_insurance_verified boolean not null default false,

  identity_verified boolean not null default false,          -- Stripe Identity / Persona selfie + ID
  identity_verification_ref text,

  background_check_status public.background_check_status not null default 'NOT_STARTED',
  checkr_candidate_id text unique,
  checkr_report_id text,
  background_checked_at timestamptz,

  drug_policy_acknowledged_at timestamptz,
  drug_policy_version text,

  stripe_account_id text unique,                              -- Stripe Connect Express
  payouts_enabled boolean not null default false,

  rating_avg numeric(3, 2),
  rating_count integer not null default 0,
  -- Reliability, for human review. There is deliberately no acceptance rate: drivers pick
  -- the rides that work for them and are never penalized for passing.
  driver_cancel_count integer not null default 0,
  ghost_cancel_count integer not null default 0,
  approved_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.vehicles (
  id uuid primary key default gen_random_uuid(),
  driver_id uuid not null references public.driver_profiles (user_id) on delete cascade,
  make text not null,
  model text not null,
  year smallint not null check (year between 1990 and 2100),
  color text not null,
  plate text not null,
  plate_state text not null default 'IN',
  vin text,
  seats smallint not null default 4 check (seats between 1 and 8),
  registration_expires_on date,
  registration_verified boolean not null default false,
  inspection_expires_on date,
  inspection_verified boolean not null default false,
  is_active boolean not null default true,
  -- Driver-declared dashcam: evidence against false reports. Riders are told on the waybill,
  -- including whether it records audio (check state recording-consent rules).
  dashcam_model text,
  dashcam_records_audio boolean,
  dashcam_registered_at timestamptz,
  created_at timestamptz not null default now(),
  unique (plate_state, plate)
);
create index vehicles_driver_idx on public.vehicles (driver_id);

-- Uploaded files live in a private storage bucket; this row tracks review state.
create table public.driver_documents (
  id uuid primary key default gen_random_uuid(),
  driver_id uuid not null references public.driver_profiles (user_id) on delete cascade,
  vehicle_id uuid references public.vehicles (id) on delete cascade,
  kind public.document_kind not null,
  storage_path text not null,
  status public.document_status not null default 'PENDING',
  expires_on date,
  reviewed_by uuid references auth.users (id),
  reviewed_at timestamptz,
  review_notes text,
  created_at timestamptz not null default now()
);
create index driver_documents_driver_idx on public.driver_documents (driver_id, kind);

-- Monthly subscriptions (Stripe Billing). Not enforced until platform_config says so.
create table public.subscription_plans (
  id uuid primary key default gen_random_uuid(),
  audience public.subscription_audience not null,
  name text not null,
  price_cents integer not null check (price_cents >= 0),
  billing_interval text not null default 'month' check (billing_interval in ('month', 'year')),
  stripe_price_id text unique,
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);

create table public.subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  plan_id uuid not null references public.subscription_plans (id),
  stripe_subscription_id text unique,
  status public.subscription_status not null,
  current_period_end timestamptz,
  cancel_at_period_end boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index subscriptions_user_idx on public.subscriptions (user_id);
