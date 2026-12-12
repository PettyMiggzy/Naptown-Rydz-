# Naptown Rydz

Name-your-price rideshare for Indiana (iOS + Android, one Expo codebase). Riders post pickup,
destination and an offer; nearby approved drivers accept; the trip runs through an
Indiana TNC-compliant state machine with per-period insured-mileage tracking.

> Not legal advice. Insurance limits, the personal-insurance requirement and statute
> references must be confirmed with Indiana counsel and the TNC insurer before launch.
> Everything that depends on those answers is a row in `platform_config`, not code.

## Layout

```
app/                    expo-router screens: (rider), (driver) — placeholders for now
src/core/               pure TypeScript shared logic (no React Native): pricing, trip
                        state machine, GPS mileage. Unit-tested with Jest.
src/lib/                Supabase client, background location task, driver online/offline
supabase/migrations/    schema, RLS, RPCs (Postgres + PostGIS). Source of truth.
supabase/tests/         end-to-end SQL test of the whole trip lifecycle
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
  - Floor bid = driver floor pay + insurance + $1.99 platform profit, grossed up for card
    processing so Stripe never eats the profit. Suggested bid uses $1.40/mile.
  - Driver payout = fare − processing − actual Period 2+3 insurance − profit.
  - The server rejects bids under the floor and estimated miles shorter than the straight line.
  - Show riders the real split ("driver keeps $X of your $Y"), not "100% to the driver".
- **Browse metro-wide, accept nearby.** `ride_board()` lists every open ride within 35 mi;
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
  DOB, so we never handle them. `checkr-webhook` records the result. A `consider` result
  always goes to a human. Optional credit-back: after N completed rides (default 10) a
  `driver_credits` row is created, to be paid as a Stripe transfer.
- **Monetization.** A per-ride flat booking fee at launch. Subscription tables and a
  `driver_subscription_required` switch exist for a later monthly membership.

## Defaults (placeholders — edit `platform_config`)

| Setting | Default |
|---|---|
| Platform profit per ride | $1.99 |
| Driver minimum pay | max($4.50, $1.15/mi) |
| Suggested driver pay | $1.40/mi (at least floor + $1.50) |
| Insurance pass-through | $0.28/mi (placeholder: use the insurer's quote) |
| Card processing estimate | 2.9% + 30¢ |
| Browse / accept radius | 35 mi / 5 mi |
| Request expiry | 15 min |
| Personal insurance required | yes |
| Driver screening fee / credit back after | $45 / 10 rides |

Not in the $1.99: Stripe Connect per-account and per-payout fees, Google Maps API calls,
chargebacks, and the insurer's deposit or minimum premium.

## Edge Functions

| Function | Auth | Purpose |
|---|---|---|
| `screening-checkout` | user JWT | Creates the screening-fee PaymentIntent for PaymentSheet |
| `stripe-webhook` | Stripe signature | Marks screening paid, sends Checkr invitation (retries self-heal) |
| `checkr-webhook` | Checkr signature | Records clear / consider / suspended / failed |

Secrets (`supabase secrets set ...`): `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`,
`CHECKR_API_KEY`, optional `CHECKR_API_BASE` (use `https://api.checkr-staging.com/v1` while
testing). Set `platform_config.checkr_package` to your Checkr package slug.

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

Then schedule `select public.close_stale_sessions();` every few minutes with pg_cron.

## Not built yet

- Edge Functions: Google Directions quote, trip payments (PaymentIntent on accept, capture
  on `CAPTURE_PENDING`), Connect onboarding, Billing webhooks, paying `driver_credits`,
  Stripe Identity.
- Screening fee: decide whether a driver who fails the check is refunded (currently
  non-refundable, as stated on the charge), and confirm with counsel that charging applicants
  is allowed in Indiana.
- Realtime Broadcast channel authorization for live driver position (`trip:<id>`).
- Every real screen (auth, request flow with Places, bid board list/map, trip, waybill,
  receipt). Visual assets will be generated with Scenario.
- Masked calling (Twilio), route-deviation alerts, admin review console.
- Period 1 is logged as one ledger row per session; confirm the insurer accepts that or
  needs per-gap intervals.
