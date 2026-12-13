# Crüz — [gocruz.app](https://gocruz.app)

The name lives in `src/brand.ts` (display name "Crüz"; identifiers `app.gocruz`, scheme `gocruz://`).
The marketing site, privacy policy and terms are in `website/` (Vercel: preset Other, root directory `website`).

Name-your-price rideshare for the United States (iOS + Android, one Expo codebase), launching
statewide in Indiana first. Riders post pickup, destination and an offer; nearby approved
drivers accept; the trip runs through a TNC-compliant state machine with per-period
insured-mileage tracking.

> Not legal advice. Insurance limits, the personal-insurance requirement and statute
> references must be confirmed with counsel and the TNC insurer in each state before launch.
> Everything that depends on those answers is configuration (`platform_config` and per-state
> `markets.config_overrides`), not code.

## Layout

```
app/                    expo-router screens: (rider), (driver) — placeholders for now
src/core/               pure TypeScript shared logic (no React Native): pricing, trip
                        state machine, GPS mileage. Unit-tested with Jest.
src/lib/                Supabase client, background location task, driver online/offline
supabase/migrations/    schema, RLS, RPCs (Postgres + PostGIS). Source of truth.
supabase/tests/         end-to-end SQL tests: trip lifecycle, screening, payments, markets
app.config.ts           Expo config incl. background location permissions
```

## Key design decisions

- **The database is authoritative.** Clients never write trips, sessions, GPS points or the
  insurance ledger; they call `security definer` RPCs. RLS lets users read only their own rows.
- **Atomic accept.** `accept_ride_request` is a single conditional `UPDATE`, so exactly one
  driver can win a request.
- **The server assigns insurance periods.** `ingest_location` decides Period 1/2/3 for every
  GPS point from the trip's `accepted_at` / `picked_up_at`, so a modified client can't move
  miles between insurance tiers.
- **Mileage** (`src/core/mileage.ts` ≡ `_session_segments` in SQL): drops fixes worse than
  50 m accuracy and jumps faster than ~120 mph, and attributes each segment to the period of
  its earlier point. Ledger rows are written when a period closes (offline, complete, cancel).
- **Driver-first pricing** (`src/core/pricing.ts` ≡ SQL `min_bid_floor_cents` /
  `suggested_bid_cents` / `fare_breakdown`, cross-checked to the cent):
  - Driver floor pay = max($4.50, $1.15 × miles).
  - Floor bid = driver floor pay + insurance + platform fee, grossed up for card processing
    so Stripe never eats the fee. The fee is 75¢ + 25¢/mile, capped at $3.00, fixed on the
    trip at accept (`platform_fee_cents`). Suggested bid uses $1.25/mile.
  - Driver payout = fare − processing − actual Period 2+3 insurance − profit.
  - The server rejects bids under the floor and estimated miles shorter than the straight line.
  - Show riders the real split ("driver keeps $X of your $Y"), not "100% to the driver".
- **Markets: national design, state-by-state launch.** `markets` has one row per state, DC
  and territory (Census boundaries), plus optional city rows with their own rules (lower
  `priority` wins inside the city). Indiana is `LIVE` statewide; everything else is
  `WAITLIST`. Ride requests must start in a live market (`OUTSIDE_SERVICE_AREA` /
  `MARKET_NOT_LIVE`). A driver has one home market, whose rules approve them; they see and
  accept rides only there. Drivers in waitlist states can sign up and upload documents, but
  can't pay for screening or go online until launch. `market_at(lat, lng)` (works signed
  out) tells the app where the user is; `join_waitlist(role, lat, lng)` collects demand.
  Any `platform_config` value can be overridden per market in `config_overrides` (validated
  on write), e.g. a higher insurance rate or wider rural radii. The ledger, trips and
  requests carry `market_id` for per-state insurer and regulator reporting.
  To launch a state: reload its boundary at full precision, set overrides and
  `compliance_notes`, then `update markets set status = 'LIVE', launched_at = now()`.
- **Browse widely, accept nearby.** `ride_board()` lists every open ride in the driver's
  market within 35 mi;
  `can_accept` is true only within 5 mi, and `accept_ride_request` enforces that radius
  against the server-held GPS position. Approved drivers can browse while offline (from the
  phone's position) so repositioning doesn't run up Period 1 insurance miles, but must be
  online to accept.
- **Compliance gate.** A driver is auto-`APPROVED` once license, personal insurance (if
  required), identity, background check, drug-policy acknowledgement, Stripe payouts and a
  verified vehicle are all in place. Expiry dates are re-checked every time they go online
  (`my_online_blockers()` lists what's missing).
- **Safety.** A 4-digit pickup PIN that only the rider can read is required to start the
  trip (5 attempts). An intoxication report suspends the driver immediately (zero
  tolerance). There is a public share-trip link, an in-app waybill and two-way ratings.
- **Driver-paid screening.** The driver uploads documents for free, then pays a one-time
  screening fee ($45 default) through Stripe. The `stripe-webhook` function marks it paid
  (idempotently) and sends a Checkr-hosted invitation, which collects the FCRA consent, SSN and
  DOB, so we never handle them. The invitation uses the driver's market state as the work
  location and that market's Checkr package. `checkr-webhook` records the result. A `consider` result
  always goes to a human. Optional credit-back: after N completed rides (default 10) a
  `driver_credits` row is created, to be paid as a Stripe transfer.
- **Fair-play rules** (each is a `platform_config` knob, overridable per state):
  - *No acceptance-rate penalties.* There is no acceptance rate anywhere; drivers browse and
    take only rides that pay. Reliability (driver cancels, ghost cancels) is tracked for
    human review only.
  - *Ghost-driver protection.* Two minutes after accepting, the driver must be 150 m closer
    to the pickup than when they accepted (or inside the arrival radius), judged from the
    server's own GPS breadcrumbs. If not, the rider's Cancel is free (`trip_progress()` tells
    the screen). `cancel_ghost_trips()` (pg_cron, every minute) auto-cancels after 5 minutes,
    charges nothing and re-posts the ride to other drivers. The driver who ghosted can't
    re-accept it.
  - *Cancellation and no-show fees go to the driver*, less card processing; the platform keeps
    none. Riders cancel free within 2 minutes; after that, cancelling while the driver
    is on the way costs $5 (`rider_late_cancel_fee_cents`, so the driver nets $4.55, above
    the $4.50 minimum); a driver who waited 5 minutes at the pickup can `report_no_show()` for $5. Fees
    are only charged against an existing card hold, and the worker captures just the fee.
  - *Neighborhood-only board.* The bid board shows the rider's area name and a pickup rounded
    to ~1 km; the street address and exact pin appear only after Accept (RLS).
  - *Dashcam badge.* Drivers register a dashcam (`register_dashcam`) and say whether it
    records audio; riders see this on the waybill before the ride. Check state recording
    consent laws before enabling audio.
  - *Raise an unclaimed offer.* If nobody has taken a ride after 10 minutes
    (`bid_raise_after_minutes`; the request itself expires at 15), the rider can raise it with
    `raise_ride_request` by at least 50¢. That re-pings drivers, restarts the clock, and the
    board shows "raised from $15.00". Raising also revives a request that expired within the
    last hour. The floor still applies and a fat-finger cap ($500) guards typos.
  - *Tips.* A rider can add a **pre-tip** while the request is open (`set_request_tip`); drivers
    see it on the board and it counts in their net and $/mile. It rides on the same card
    charge as the fare. After the ride, `tip_trip` adds a one-time **post-ride tip** (min $1,
    within 7 days) as its own charge. Drivers keep 100% of tips by default and the platform
    absorbs the card fee (~2.9% on a pre-tip, 2.9% + 30¢ on a post-ride tip); set
    `tip_driver_pays_processing` to pass it to the driver instead. Cancelled trips take no tip.
  - *Human-set prices only.* Bids are typed by riders; the server enforces a floor and never
    adjusts a price by who is asking.
- **Monetization.** A per-ride booking fee at launch (75¢ + 25¢/mi, max $3). Subscription tables and a
  `driver_subscription_required` switch exist for a later monthly membership.

## Defaults (placeholders: edit `platform_config`, or override per state)

| Setting | Default |
|---|---|
| Platform fee per ride | 75¢ + 25¢/mi, max $3.00 (rider points and driver rewards come out of it) |
| Driver minimum pay | max($4.50, $1.15/mi) |
| Suggested driver pay | $1.25/mi (at least floor + $1.00) |
| Insurance pass-through | $0.28/mi (placeholder: use the insurer's quote; see `docs/insurance/`) |
| Card processing estimate | 2.9% + 30¢ |
| Browse / accept radius | 35 mi / 5 mi |
| Request expiry | 15 min |
| Personal insurance required | yes |
| Driver screening fee / credit back after | $45 / 10 rides |
| Rider Crüz Points per ride | 25 up to 3 mi, 40 up to 8 mi, 50 beyond (1 point = 1¢; 500 = $5 credit) |
| Founding Driver | keep the Crüz fee on the first 50 rides; drivers who sign up before `founding_driver_until` (unset = window open: **set it to the launch date**) |
| Fee back | every 20th ride, the driver keeps the Crüz fee |
| Driver milestones | $25 / $75 / $150 at 100 / 500 / 1,000 rides |
| Rider referral (driver's code) | $10 to the driver after the rider's 10th ride |

Driver rewards never cost Crüz money out of pocket (migration 016). A ride's "net" is the Crüz
fee minus that rider's points. Founding Driver and fee-back rides pay the driver exactly that
net; milestones wait until 40% of the driver's lifetime net covers them, and referrals until 50%
of the referred rider's net does. All are paid as `driver_credits` Stripe transfers.

Not in the platform fee: Stripe Connect per-account and per-payout fees, Google Maps API calls,
chargebacks, and the insurer's deposit or minimum premium.

## Payments (Stripe Connect)

Riders save a card once (PaymentSheet, setup mode). Trips use **destination charges**:

1. **Driver accepts:** an `AUTHORIZE` job places a manual-capture hold for the fare on the
   rider's card, with `transfer_data.destination` set to the driver's Express account. The
   trip can't move to `IN_PROGRESS` until the hold succeeds. A declined card cancels the trip
   before pickup.
2. **Dropoff:** a `CAPTURE` job captures the fare with `application_fee_amount = fare −
   driver payout`, so the driver's share lands in their account and the platform keeps
   profit + insurance + processing.
3. **Cancel:** a `CANCEL` job releases the hold.
4. **Driver credits** (e.g. the $45 screening credit): a `PAY_CREDIT` job sends a Stripe
   transfer from the platform balance.

The database never calls Stripe. Triggers write jobs to `payment_jobs`; the `payment-worker`
function claims them, calls Stripe with per-job idempotency keys, and records the result.
Failures retry with backoff (1 min doubling to 1 h, 10 tries), and a job abandoned mid-run is
reclaimed after 5 min. A crash or Stripe outage delays money but can never double-charge.

## Edge Functions

| Function | Auth | Purpose |
|---|---|---|
| `rider-payment-setup` | user JWT | SetupIntent + ephemeral key for saving a rider's card |
| `connect-onboarding` | user JWT | Creates the driver's Express account; returns onboarding or dashboard link |
| `screening-checkout` | user JWT | Screening-fee PaymentIntent for PaymentSheet |
| `payment-worker` | `x-worker-secret` (JWT check off) | Processes the payment job outbox |
| `support-alerts` | `x-worker-secret` (JWT check off) | Emails safety reports to support@gocruz.app over SMTP (secrets `SMTP_USER`, `SMTP_PASS`; port 465) |
| `stripe-webhook` | Stripe signature | Screening paid → Checkr invite; trip holds/captures/cancels; saved cards; `account.updated` → payouts enabled |
| `checkr-webhook` | Checkr signature | Records clear / consider / suspended / failed |

## Setting up Stripe (when you're ready)

1. In the Stripe dashboard, create a **separate account** for Crüz (account name, top
   left, then **New account**). You can sign up as an individual. Stay in **test mode**.
2. Turn on **Connect** and choose **Express** accounts.
3. Add two webhook endpoints, both pointing to
   `https://<project-ref>.supabase.co/functions/v1/stripe-webhook`:
   - **Your account** events: `payment_intent.succeeded`,
     `payment_intent.amount_capturable_updated`, `payment_intent.canceled`,
     `setup_intent.succeeded`
   - **Connected accounts** events: `account.updated`
4. Set the Supabase secrets with `supabase secrets set NAME=value`. Never paste keys into chat.

| Secret | Value |
|---|---|
| `STRIPE_SECRET_KEY` | test secret key (`sk_test_...`) |
| `STRIPE_WEBHOOK_SECRET` | signing secret of the "your account" endpoint |
| `STRIPE_CONNECT_WEBHOOK_SECRET` | signing secret of the "connected accounts" endpoint |
| `STRIPE_MOBILE_API_VERSION` | API version the `@stripe/stripe-react-native` SDK expects (check its docs) |
| `CONNECT_RETURN_URL` / `CONNECT_REFRESH_URL` | `https://gocruz.app/connect/return` / `https://gocruz.app/connect/refresh` (in `website/connect/`, they redirect to `gocruz://onboarding`) |
| `PAYMENT_WORKER_SECRET` | any long random string |
| `CHECKR_API_KEY`, optional `CHECKR_API_BASE` | staging: `https://api.checkr-staging.com/v1` |

5. Put the publishable key (`pk_test_...`) in the app's `.env`.
6. Run the payment worker every minute, keeping its secret in Vault:

```sql
select vault.create_secret('<same PAYMENT_WORKER_SECRET>', 'payment_worker_secret');
select cron.schedule('payment-worker', '* * * * *', $$
  select net.http_post(
    url := 'https://<project-ref>.supabase.co/functions/v1/payment-worker',
    headers := jsonb_build_object('x-worker-secret',
      (select decrypted_secret from vault.decrypted_secrets where name = 'payment_worker_secret')));
$$);
select cron.schedule('close-stale-sessions', '*/5 * * * *', $$ select public.close_stale_sessions(); $$);
select cron.schedule('cancel-ghost-trips', '* * * * *', $$ select public.cancel_ghost_trips(); $$);
-- Crüz Points: expire a balance after points_expire_after_days (365) with no points earned or spent (daily, 09:17 UTC).
select cron.schedule('expire-inactive-points', '17 9 * * *', $$ select public.expire_inactive_points(); $$);
```

On the live project (`vimzpzrmcgjbozcmlcnk`) the last three jobs are already scheduled; only
the `payment-worker` job (which needs the Vault secret) is left to add.

Optional, for lower latency: add a Database Webhook on `payment_jobs` INSERT that calls the
worker with the same header.

## Business metrics

`metrics_daily` holds one row per Indiana-time day: signups, requests and fill rate, time to
accept, offers passed or timed out, trips, miles, what riders paid, tips, driver earnings (also
per online hour), the Crüz fee, points credits, driver rewards, Crüz net, repeat riders, ratings
and active members. pg_cron refreshes today and yesterday every hour (`capture-metrics`).
`select kpi_summary(7)` compares the last 7 days with the 7 before and adds all-time totals.
Both are service-role only: riders and drivers can't read them.

## Running

```bash
npm install --legacy-peer-deps
cp .env.example .env          # fill in Supabase, Google Maps, Stripe keys
npm run typecheck
npm test                      # src/core unit tests
# DB tests need a local Postgres 16 + PostGIS 3:
PGHOST=... PGPORT=... PGUSER=postgres npm run test:db
# Edge Function type-check + tests (Deno 2):
cd supabase/functions && deno check --no-config */index.ts && deno test --no-config --allow-env _shared/
```

The app needs a development build (`npx expo run:android` or an EAS dev build). Expo Go
can't run background location or Stripe.

Applying to Supabase (a new project, not yet created):

```bash
supabase link --project-ref <ref>
supabase db push
```


## Store builds (EAS)

`eas.json` has three profiles: `development` (dev client for testing on your phone),
`preview` (installable test build: an APK on Android, ad hoc on iPhone) and `production`
(App Store / Play Store; build numbers count up on their own).

1. Create the project on expo.dev, link this GitHub repo, and add the project ID to
   `app.config.ts` (`extra.eas.projectId`; it isn't a secret).
2. On expo.dev, set `EXPO_PUBLIC_SUPABASE_URL`, `EXPO_PUBLIC_SUPABASE_ANON_KEY`,
   `EXPO_PUBLIC_STRIPE_PUBLISHABLE_KEY` and `EXPO_PUBLIC_GOOGLE_MAPS_API_KEY` for each environment.
3. Connect the Apple Developer and Google Play accounts in expo.dev (credentials stay with Expo).
4. Build `preview` first and test on real phones; then `production` and submit.

The driver ride board shows clearly labelled sample rides (`sampleBoard()` in
`src/core/board.ts`, same math as `ride_board`) to drivers who aren't approved yet or face an
empty board, so the board can be tried before launch.

## App screens (all built; untested on a device until a Supabase project exists)

- `app/(auth)`: email one-time-code sign-in, rider/driver choice (drivers pick a state), waitlist.
- `app/(rider)`: request composer (pickup from GPS, destination search, route, offer + pre-tip with the
  "driver keeps $X" breakdown), add card (Stripe PaymentSheet), waiting screen (countdown, raise offer, cancel),
  live trip (PIN, driver/vehicle/plate, dashcam notice, map, share link, 911, report, cancel with fee warning),
  receipt + rating + tip, trip history, account.
- `app/(driver)`: setup checklist (document uploads, vehicle + dashcam, safety policy, $45 screening, Stripe
  Connect), online toggle, ride board, active trip (navigate, arrive, PIN, start, complete, no-show, cancel),
  earnings, account.
- `app/t/[token]`: public "follow my ride" viewer (no account).
- `supabase/functions/maps`: Google proxy (Places API (New), Routes API, Geocoding API); needs the `GOOGLE_MAPS_SERVER_KEY` secret
  (a separate, server-restricted key from the app's `EXPO_PUBLIC_GOOGLE_MAPS_API_KEY`).
- Migration `..._driver_document_storage.sql` creates the private `driver-docs` bucket (skipped on plain Postgres).

## Not built yet

- Schedule `cancel_ghost_trips()` every minute with pg_cron (see "Setting up Stripe").
- Random live selfie checks before going online (needs a face-match vendor, e.g. Stripe
  Identity), masked calling and expiring numbers (Twilio), dashcam upload/dispute log.

- Edge Functions: Billing (monthly membership) webhooks, Stripe Identity.
- Live end-to-end run against Stripe test mode (needs the new account's keys).
- Screening fee: decide whether a driver who fails the check is refunded (currently
  non-refundable, as stated on the charge), and confirm with counsel that charging applicants
  is allowed in Indiana (and each later state).
- App-side pricing (`src/core/pricing.ts`) uses platform defaults for instant display;
  screens should show the server's `min_bid_floor_cents(miles, market)` once a state has
  overrides.
- Waitlist notifications when a state launches (`market_waitlist.notified_at` is ready).
- Realtime Broadcast channel authorization for live driver position (`trip:<id>`).
- Every real screen (auth, request flow with Places, bid board list/map, trip, waybill,
  receipt). Visual assets will be generated with Scenario.
- Masked calling (Twilio), route-deviation alerts, admin review console.
- Period 1 is logged as one ledger row per session; confirm the insurer accepts that or
  needs per-gap intervals.
