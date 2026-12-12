-- Raising an unclaimed offer, pre-tips on the board, and tipping after the ride.
\set ON_ERROR_STOP 1
\set QUIET 1
\set rider '00000000-0000-0000-0000-0000000000a1'
\set rider2 '00000000-0000-0000-0000-0000000000a2'
\set d1 '00000000-0000-0000-0000-0000000000d1'
\set d2 '00000000-0000-0000-0000-0000000000d2'

-- Clean slate: end anything left active by earlier suites.
update trips set status = 'CANCELLED', cancelled_at = now() where status in ('ACCEPTED', 'ARRIVED_AT_PICKUP', 'IN_PROGRESS');
update ride_requests set status = 'CANCELLED' where status in ('OPEN', 'ACCEPTED');
select id as v2 from vehicles where driver_id = :'d2' \gset

create function pg_temp.at(p_lat double precision, p_lng double precision) returns jsonb
language sql as $$ select jsonb_build_array(jsonb_build_object('lat', p_lat, 'lng', p_lng, 'accuracy', 5, 'recorded_at', now())) $$;

set role authenticated;
select set_config('request.jwt.claim.sub', :'d2', false);
select go_online(:'v2');
select ingest_location(pg_temp.at(39.7783, -86.1581));

-- ---- Pre-tip is visible on the board and counted in the driver's net --------------------------
select set_config('request.jwt.claim.sub', :'rider', false);
select create_ride_request(39.7784,-86.1581,'1 Pickup St','Downtown',39.8084,-86.1581,'Dropoff Ave','Fall Creek',2.5,12,1500) as req \gset
select set_config('request.jwt.claim.sub', :'d2', false);
select est_driver_net_cents as net0 from ride_board() \gset
select set_config('request.jwt.claim.sub', :'rider', false);
select tests.expect_error(format('select set_request_tip(%L, -1)', :'req'), 'INVALID_TIP');
select tests.expect_error(format('select set_request_tip(%L, 999999)', :'req'), 'INVALID_TIP');
select set_request_tip(:'req', 200);
select set_config('request.jwt.claim.sub', :'d2', false);
select tests.ok((select tip_cents = 200 and est_driver_net_cents = :net0 + 200 and raised_from_cents is null from ride_board()),
                'board shows the pre-tip and the driver net includes it');

-- ---- Raising the offer ---------------------------------------------------------------------
select set_config('request.jwt.claim.sub', :'rider', false);
select tests.expect_error(format('select raise_ride_request(%L, 1700)', :'req'), 'RAISE_TOO_EARLY');
reset role;
update ride_requests set created_at = now() - interval '11 minutes' where id = :'req';
set role authenticated;
select set_config('request.jwt.claim.sub', :'rider2', false);
select tests.expect_error(format('select raise_ride_request(%L, 1700)', :'req'), 'REQUEST_NOT_OPEN');   -- not theirs
select set_config('request.jwt.claim.sub', :'rider', false);
select tests.expect_error(format('select raise_ride_request(%L, 1520)', :'req'), 'RAISE_TOO_SMALL');
select tests.expect_error(format('select raise_ride_request(%L, 60000)', :'req'), 'BID_TOO_HIGH');
select tests.ok(raise_ride_request(:'req', 1700) ->> 'bid_cents' = '1700', 'raise accepted');
select tests.expect_error(format('select raise_ride_request(%L, 1800)', :'req'), 'RAISE_TOO_EARLY');   -- clock restarts
select set_config('request.jwt.claim.sub', :'d2', false);
select tests.ok((select bid_cents = 1700 and raised_from_cents = 1500 from ride_board()), 'board shows the raised offer');

-- An expired request is revived by raising (within the revive window).
reset role;
update ride_requests set expires_at = now() - interval '5 minutes', bid_raised_at = now() - interval '11 minutes' where id = :'req';
set role authenticated;
select set_config('request.jwt.claim.sub', :'d2', false);
select tests.ok((select count(*) = 0 from ride_board()), 'expired request is off the board');
select set_config('request.jwt.claim.sub', :'rider', false);
select raise_ride_request(:'req', 1800);
select tests.ok((select status = 'OPEN' and expires_at > now() and raise_count = 2 and original_bid_cents = 1500 and bid_cents = 1800
                   from ride_requests where id = :'req'), 'revived with a fresh expiry');
reset role;
update ride_requests set expires_at = now() - interval '2 hours' where id = :'req';
set role authenticated;
select set_config('request.jwt.claim.sub', :'rider', false);
select tests.expect_error(format('select raise_ride_request(%L, 1900)', :'req'), 'REQUEST_NOT_OPEN');   -- too old to revive
reset role;
update ride_requests set expires_at = now() + interval '10 minutes', bid_raised_at = now() where id = :'req';

-- ---- Ride it: the pre-tip rides on the fare's charge ---------------------------------------------
set role authenticated;
select set_config('request.jwt.claim.sub', :'d2', false);
select ingest_location(pg_temp.at(39.7783, -86.1581));
select accept_ride_request(:'req') as trip \gset
reset role;
select tests.ok((select tip_cents = 200 and fare_cents = 1800 from trips where id = :'trip'), 'trip carries the fare and pre-tip');
update trips set payment_status = 'AUTHORIZED' where id = :'trip';
select pickup_pin as pin from trip_secrets where trip_id = :'trip' \gset
set role authenticated;
select set_config('request.jwt.claim.sub', :'d2', false);
select ingest_location(pg_temp.at(39.7783, -86.1581));
select advance_trip(:'trip', 'ARRIVED_AT_PICKUP');
select advance_trip(:'trip', 'IN_PROGRESS', :'pin');
select advance_trip(:'trip', 'COMPLETED');
select set_config('request.jwt.claim.sub', :'rider', false);
select tests.ok((select total_cents = 1800 + 200 and line_items -> 'items' @> '[{"label": "Tip for your driver", "cents": 200}]'
                   from receipts where trip_id = :'trip'), 'receipt includes the tip');
reset role;
select id as cap_job from payment_jobs where trip_id = :'trip' and action = 'CAPTURE' \gset
select tests.ok((_payment_job_context(:cap_job) ->> 'capture_cents')::int = 2000
                and (_payment_job_context(:cap_job) ->> 'driver_payout_cents')::int = (select driver_payout_cents + 200 from trips where id = :'trip'),
                'one charge covers fare + tip, driver receives payout + full tip');

-- ---- Tip after the ride -------------------------------------------------------------------------
set role authenticated;
select set_config('request.jwt.claim.sub', :'rider', false);
select tests.expect_error(format('select tip_trip(%L, 50)', :'trip'), 'INVALID_TIP');        -- under the $1 minimum
select tests.expect_error(format('select tip_trip(%L, 99999)', :'trip'), 'INVALID_TIP');
select set_config('request.jwt.claim.sub', :'rider2', false);
select tests.expect_error(format('select tip_trip(%L, 300)', :'trip'), 'TRIP_NOT_FOUND');
select set_config('request.jwt.claim.sub', :'d2', false);
select tests.expect_error(format('select tip_trip(%L, 300)', :'trip'), 'TRIP_NOT_FOUND');    -- drivers can't tip themselves
select set_config('request.jwt.claim.sub', :'rider', false);
select tip_trip(:'trip', 300);
select tests.expect_error(format('select tip_trip(%L, 300)', :'trip'), 'TIP_ALREADY_SENT');
reset role;
select id as tip_job from payment_jobs where trip_id = :'trip' and action = 'TIP' \gset
select tests.ok((_payment_job_context(:tip_job) ->> 'tip_charge_cents')::int = 300
                and (_payment_job_context(:tip_job) ->> 'tip_fee_cents')::int = 0, 'worker charges the tip, driver keeps all of it');
set role service_role;
select _record_trip_tip(:'trip', 'pi_tip_1', 'PAID');
select _record_trip_tip(:'trip', 'pi_tip_2', 'FAILED');   -- a late duplicate cannot undo a paid tip
reset role;
select tests.ok((select post_tip_status = 'PAID' and post_tip_payment_intent_id = 'pi_tip_1' from trips where id = :'trip'), 'paid tip is final');
set role authenticated;
select tests.expect_error('select _record_trip_tip(gen_random_uuid(), null, ''PAID'')', 'permission denied%');
reset role;

-- A completed trip can only be tipped inside the window, and an unfinished one not at all.
update trips set post_tip_at = null, completed_at = now() - interval '8 days' where id = :'trip';
set role authenticated;
select set_config('request.jwt.claim.sub', :'rider', false);
select tests.expect_error(format('select tip_trip(%L, 300)', :'trip'), 'TIP_WINDOW_CLOSED');
reset role;

-- Optional: pass card fees on tips to the driver.
update platform_config set tip_driver_pays_processing = true;
select tests.ok(_tip_fee_cents(1000, true) = 29 + 30 and _tip_fee_cents(1000, false) = 29 and _tip_fee_cents(20, true) = 20,
                'processing share, never more than the tip');
update platform_config set tip_driver_pays_processing = false;
select tests.ok(_tip_fee_cents(1000, true) = 0, 'default: tips are 100% the driver''s');

\echo RAISE AND TIP TESTS PASSED
