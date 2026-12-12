-- driver sessions (Period 1), live locations, ride requests, trips (Periods 2/3),
-- GPS breadcrumbs, the TNC insurance mileage ledger, receipts, ratings and safety reports.

-- One row per online stint. Period 1 = online with no accepted trip.
create table public.driver_sessions (
  id uuid primary key default gen_random_uuid(),
  driver_id uuid not null references public.driver_profiles (user_id) on delete cascade,
  vehicle_id uuid not null references public.vehicles (id),
  started_at timestamptz not null default now(),
  ended_at timestamptz,
  end_reason text,                       -- 'DRIVER', 'STALE', 'SUSPENDED', ...
  period1_miles numeric(10, 3),
  check (ended_at is null or ended_at >= started_at)
);
create unique index driver_sessions_one_open on public.driver_sessions (driver_id) where ended_at is null;

-- Latest known position per driver; used for ST_DWithin matching. High-frequency rider
-- tracking goes over Realtime Broadcast, not through this table.
create table public.driver_locations (
  driver_id uuid primary key references public.driver_profiles (user_id) on delete cascade,
  location extensions.geography(Point, 4326),
  heading real,
  speed_mps real,
  accuracy_m real,
  is_online boolean not null default false,
  updated_at timestamptz not null default now()
);
create index driver_locations_geo_idx on public.driver_locations using gist (location) where is_online;

create table public.ride_requests (
  id uuid primary key default gen_random_uuid(),
  rider_id uuid not null references public.profiles (id) on delete cascade,
  market_id text not null references public.markets (id),   -- market of the pickup point
  pickup extensions.geography(Point, 4326) not null,
  pickup_address text not null,
  pickup_area text,                      -- neighborhood shown on the bid board
  dropoff extensions.geography(Point, 4326) not null,
  dropoff_address text not null,
  dropoff_area text,
  est_miles numeric(8, 2) not null check (est_miles > 0),
  est_minutes integer not null check (est_minutes > 0),
  bid_cents integer not null check (bid_cents > 0),
  floor_cents integer not null,          -- floor at time of posting, for audit
  seats smallint not null default 1 check (seats between 1 and 8),
  rider_note text check (char_length(rider_note) <= 280),
  status public.ride_request_status not null default 'OPEN',
  expires_at timestamptz not null,
  -- Rider raised an unclaimed offer (bid_cents is always the current offer).
  original_bid_cents integer,
  bid_raised_at timestamptz,
  raise_count integer not null default 0,
  -- Optional pre-tip, shown to drivers on the board and paid on completion.
  tip_cents integer not null default 0 check (tip_cents >= 0),
  created_at timestamptz not null default now(),
  check (bid_cents >= floor_cents)
);
create index ride_requests_market_open_idx on public.ride_requests (market_id) where status = 'OPEN';
create index ride_requests_open_pickup_idx on public.ride_requests using gist (pickup) where status = 'OPEN';
create index ride_requests_rider_idx on public.ride_requests (rider_id, created_at desc);
create unique index ride_requests_one_open_per_rider on public.ride_requests (rider_id) where status = 'OPEN';

-- Driver counter-offers (UI comes later; table exists so it needs no migration).
create table public.bids (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references public.ride_requests (id) on delete cascade,
  driver_id uuid not null references public.driver_profiles (user_id) on delete cascade,
  amount_cents integer not null check (amount_cents > 0),
  status public.bid_status not null default 'PENDING',
  created_at timestamptz not null default now(),
  unique (request_id, driver_id)
);

create table public.trips (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references public.ride_requests (id),   -- a re-posted request can get a new trip
  market_id text not null references public.markets (id),
  rider_id uuid not null references public.profiles (id),
  driver_id uuid not null references public.driver_profiles (user_id),
  vehicle_id uuid not null references public.vehicles (id),
  session_id uuid not null references public.driver_sessions (id),
  status public.trip_status not null default 'ACCEPTED',

  fare_cents integer not null check (fare_cents > 0),
  platform_profit_cents integer not null,  -- fixed at accept time
  processing_fee_cents integer not null,   -- card processing estimate, fixed at accept time
  insurance_fee_cents integer,             -- from actual Period 2+3 miles at close
  driver_payout_cents integer,             -- fare - processing - insurance - profit

  accepted_at timestamptz not null default now(),   -- Period 2 starts
  arrived_at timestamptz,
  picked_up_at timestamptz,                         -- Period 3 starts
  completed_at timestamptz,
  cancelled_at timestamptz,
  cancelled_by uuid references auth.users (id),
  cancel_reason text,
  -- RIDER_FREE | RIDER_LATE | GHOST_DRIVER | GHOST_AUTO | DRIVER | RIDER_NO_SHOW | PAYMENT_FAILED
  cancel_kind text,
  cancellation_fee_cents integer not null default 0 check (cancellation_fee_cents >= 0),
  tip_cents integer not null default 0,             -- pre-tip, copied from the request at accept
  tip_fee_cents integer not null default 0,         -- card fees the driver bears on it (usually 0)
  post_tip_cents integer,                           -- tip added after the ride
  post_tip_fee_cents integer not null default 0,
  post_tip_at timestamptz,
  post_tip_status text check (post_tip_status in ('PENDING', 'PAID', 'FAILED')),
  post_tip_payment_intent_id text unique,
  accept_pickup_m double precision,                 -- driver's distance to pickup at accept

  period2_miles numeric(10, 3),
  period3_miles numeric(10, 3),

  payment_intent_id text unique,
  payment_status public.payment_status not null default 'NONE',

  share_token uuid not null unique default gen_random_uuid(),   -- public "share my trip" link
  created_at timestamptz not null default now()
);
create unique index trips_one_active_per_driver on public.trips (driver_id)
  where status in ('ACCEPTED', 'ARRIVED_AT_PICKUP', 'IN_PROGRESS');
create unique index trips_one_active_per_rider on public.trips (rider_id)
  where status in ('ACCEPTED', 'ARRIVED_AT_PICKUP', 'IN_PROGRESS');
create unique index trips_one_live_per_request on public.trips (request_id) where status <> 'CANCELLED';
create index trips_driver_idx on public.trips (driver_id, accepted_at desc);
create index trips_rider_idx on public.trips (rider_id, accepted_at desc);

-- Rider-only secrets. Kept off `trips` because the driver can read that row.
create table public.trip_secrets (
  trip_id uuid primary key references public.trips (id) on delete cascade,
  pickup_pin char(4) not null,
  pin_attempts integer not null default 0
);

-- Every GPS fix while online. `period` is assigned by the server from trip/session state,
-- never by the client. trip_id is null for Period 1 points.
create table public.gps_breadcrumbs (
  id bigint generated always as identity primary key,
  driver_id uuid not null references public.driver_profiles (user_id) on delete cascade,
  session_id uuid not null references public.driver_sessions (id) on delete cascade,
  trip_id uuid references public.trips (id) on delete cascade,
  period smallint not null check (period in (1, 2, 3)),
  location extensions.geography(Point, 4326) not null,
  heading real,
  speed_mps real,
  accuracy_m real,
  recorded_at timestamptz not null,
  received_at timestamptz not null default now()
);
create index gps_breadcrumbs_session_idx on public.gps_breadcrumbs (session_id, recorded_at);
create index gps_breadcrumbs_trip_idx on public.gps_breadcrumbs (trip_id, recorded_at) where trip_id is not null;

-- Insurance reporting ledger: one immutable row per closed period interval.
create table public.tnc_period_ledger (
  id bigint generated always as identity primary key,
  market_id text not null references public.markets (id),   -- insurers price and report per state
  driver_id uuid not null references public.driver_profiles (user_id),
  session_id uuid not null references public.driver_sessions (id),
  trip_id uuid references public.trips (id),
  period smallint not null check (period in (1, 2, 3)),
  started_at timestamptz not null,
  ended_at timestamptz not null,
  miles numeric(10, 3) not null check (miles >= 0),
  insurance_fee_cents integer,
  created_at timestamptz not null default now(),
  check ((period = 1) = (trip_id is null)),
  unique (trip_id, period)
);
create index tnc_period_ledger_reporting_idx on public.tnc_period_ledger (market_id, ended_at, period);

create table public.receipts (
  id uuid primary key default gen_random_uuid(),
  trip_id uuid not null unique references public.trips (id),
  rider_id uuid not null references public.profiles (id),
  driver_id uuid not null references public.driver_profiles (user_id),
  line_items jsonb not null,
  total_cents integer not null,
  issued_at timestamptz not null default now()
);

create table public.trip_ratings (
  id uuid primary key default gen_random_uuid(),
  trip_id uuid not null references public.trips (id) on delete cascade,
  rater_id uuid not null references public.profiles (id),
  ratee_id uuid not null references public.profiles (id),
  stars smallint not null check (stars between 1 and 5),
  comment text check (char_length(comment) <= 500),
  created_at timestamptz not null default now(),
  unique (trip_id, rater_id)
);

create type public.safety_report_kind as enum
  ('INTOXICATION', 'UNSAFE_DRIVING', 'HARASSMENT', 'WRONG_DRIVER_OR_VEHICLE', 'OTHER');

create table public.safety_reports (
  id uuid primary key default gen_random_uuid(),
  trip_id uuid references public.trips (id),
  reporter_id uuid not null references public.profiles (id),
  subject_id uuid references public.profiles (id),
  kind public.safety_report_kind not null,
  details text check (char_length(details) <= 2000),
  location extensions.geography(Point, 4326),
  auto_action text,                      -- e.g. 'DRIVER_SUSPENDED'
  resolved_at timestamptz,
  resolution text,
  created_at timestamptz not null default now()
);
create index safety_reports_open_idx on public.safety_reports (created_at) where resolved_at is null;
