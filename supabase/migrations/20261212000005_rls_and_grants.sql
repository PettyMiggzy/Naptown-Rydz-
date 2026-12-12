-- row-level security and privileges.
-- Model: app users get SELECT on their own rows and write only through RPCs (0004).
-- The service role (Edge Functions, admin tooling, webhooks) bypasses RLS.

-- Tables: start from nothing, then grant narrowly.
revoke all on all tables in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;
grant select on all tables in schema public to authenticated;

-- Profiles: users may edit a few display fields only (ratings, Stripe ids are server-owned).
grant update (full_name, first_name, avatar_url) on public.profiles to authenticated;
-- Drivers record their own uploaded documents (file goes to private storage first).
grant insert (driver_id, vehicle_id, kind, storage_path) on public.driver_documents to authenticated;

alter table public.platform_config     enable row level security;
alter table public.markets             enable row level security;
alter table public.profiles            enable row level security;
alter table public.driver_profiles     enable row level security;
alter table public.vehicles            enable row level security;
alter table public.driver_documents    enable row level security;
alter table public.subscription_plans  enable row level security;
alter table public.subscriptions       enable row level security;
alter table public.driver_sessions     enable row level security;
alter table public.driver_locations    enable row level security;
alter table public.ride_requests       enable row level security;
alter table public.bids                enable row level security;
alter table public.trips               enable row level security;
alter table public.trip_secrets        enable row level security;
alter table public.gps_breadcrumbs     enable row level security;
alter table public.tnc_period_ledger   enable row level security;
alter table public.receipts            enable row level security;
alter table public.trip_ratings        enable row level security;
alter table public.safety_reports      enable row level security;

create policy "config readable" on public.platform_config for select to authenticated using (true);
create policy "markets readable" on public.markets for select to authenticated using (true);

create policy "own profile" on public.profiles for select to authenticated using (id = auth.uid());
create policy "own profile update" on public.profiles for update to authenticated
  using (id = auth.uid()) with check (id = auth.uid());

create policy "own driver profile" on public.driver_profiles for select to authenticated using (user_id = auth.uid());
create policy "own vehicles" on public.vehicles for select to authenticated using (driver_id = auth.uid());

create policy "own documents" on public.driver_documents for select to authenticated using (driver_id = auth.uid());
create policy "own documents insert" on public.driver_documents for insert to authenticated
  with check (
    driver_id = auth.uid()
    and (vehicle_id is null or exists (select 1 from public.vehicles v where v.id = vehicle_id and v.driver_id = auth.uid()))
  );

create policy "active plans" on public.subscription_plans for select to authenticated using (is_active);
create policy "own subscriptions" on public.subscriptions for select to authenticated using (user_id = auth.uid());

create policy "own sessions" on public.driver_sessions for select to authenticated using (driver_id = auth.uid());

-- Riders can read their assigned driver's position during an active trip (Realtime fallback;
-- the primary live feed is a Broadcast channel per trip).
create policy "own or assigned driver location" on public.driver_locations for select to authenticated
  using (
    driver_id = auth.uid()
    or exists (select 1 from public.trips t
                where t.driver_id = driver_locations.driver_id and t.rider_id = auth.uid()
                  and t.status in ('ACCEPTED', 'ARRIVED_AT_PICKUP', 'IN_PROGRESS'))
  );

-- Drivers see open requests only through ride_board(); here they see only
-- requests they have accepted.
create policy "rider or assigned driver" on public.ride_requests for select to authenticated
  using (
    rider_id = auth.uid()
    or exists (select 1 from public.trips t where t.request_id = ride_requests.id and t.driver_id = auth.uid())
  );

create policy "own bids or bids on my request" on public.bids for select to authenticated
  using (driver_id = auth.uid()
         or exists (select 1 from public.ride_requests r where r.id = bids.request_id and r.rider_id = auth.uid()));

create policy "trip parties" on public.trips for select to authenticated
  using (auth.uid() in (rider_id, driver_id));

-- The pickup PIN is for the rider's eyes only.
create policy "rider sees pin" on public.trip_secrets for select to authenticated
  using (exists (select 1 from public.trips t where t.id = trip_secrets.trip_id and t.rider_id = auth.uid()));

create policy "own breadcrumbs" on public.gps_breadcrumbs for select to authenticated using (driver_id = auth.uid());
create policy "own ledger" on public.tnc_period_ledger for select to authenticated using (driver_id = auth.uid());

create policy "receipt parties" on public.receipts for select to authenticated
  using (auth.uid() in (rider_id, driver_id));

create policy "ratings i gave" on public.trip_ratings for select to authenticated using (rater_id = auth.uid());
create policy "reports i filed" on public.safety_reports for select to authenticated using (reporter_id = auth.uid());

-- Functions: nothing is executable by default; grant the public RPC surface explicitly.
revoke execute on all functions in schema public from public, anon, authenticated;

grant execute on function
  public.insurance_fee_cents(numeric, text),
  public.min_bid_floor_cents(numeric, text),
  public.suggested_bid_cents(numeric, text),
  public.processing_fee_cents(integer),
  public.fare_breakdown(integer, numeric, text),
  public.has_active_subscription(uuid, public.subscription_audience),
  public.my_online_blockers(),
  public.become_driver(text),
  public.acknowledge_drug_policy(),
  public.register_vehicle(text, text, smallint, text, text, text, text, smallint),
  public.go_online(uuid),
  public.go_offline(),
  public.ingest_location(jsonb),
  public.create_ride_request(double precision, double precision, text, text, double precision, double precision,
                             text, text, numeric, integer, integer, smallint, text),
  public.cancel_ride_request(uuid),
  public.raise_ride_request(uuid, integer),
  public.set_request_tip(uuid, integer),
  public.tip_trip(uuid, integer),
  public.ride_board(double precision, double precision),
  public.accept_ride_request(uuid),
  public.advance_trip(uuid, public.trip_status, text),
  public.cancel_trip(uuid, text),
  public.trip_progress(uuid),
  public.report_no_show(uuid),
  public.register_dashcam(uuid, text, boolean),
  public.get_waybill(uuid),
  public.rate_trip(uuid, smallint, text),
  public.report_safety_issue(uuid, public.safety_report_kind, text, double precision, double precision)
to authenticated;

grant execute on function public.get_shared_trip(uuid) to anon, authenticated;
grant execute on function public.market_at(double precision, double precision) to anon, authenticated;

-- Supabase grants EXECUTE to anon/authenticated on new functions by default; stop that so a
-- future helper is private unless granted on purpose.
alter default privileges in schema public revoke execute on functions from public, anon, authenticated;

-- Realtime: riders follow trip status; riders follow their request. (Drivers get board pings
-- via _notify_board broadcast and re-query.) Guarded so the file also runs on plain Postgres.
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.trips, public.ride_requests;
  end if;
end $$;
