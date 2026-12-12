-- Cancellations: rider grace period, ghost-driver protection (manual and automatic), late
-- cancel and no-show fees paid to the driver, re-posting to another driver, dashcam badge.
\set ON_ERROR_STOP 1
\set QUIET 1
\set rider '00000000-0000-0000-0000-0000000000a1'
\set d1 '00000000-0000-0000-0000-0000000000d1'
\set d2 '00000000-0000-0000-0000-0000000000d2'

select id as v1 from vehicles where driver_id = :'d1' \gset
select id as v2 from vehicles where driver_id = :'d2' \gset
update ride_requests set status = 'CANCELLED' where status = 'OPEN';
update platform_config set rider_late_cancel_fee_cents = 300;   -- off by default; on for these tests

-- d2 online and fresh, ~0.95 km south of the pickup (39.7784, -86.1581)
set role authenticated;
select set_config('request.jwt.claim.sub', :'d2', false);
select go_online(:'v2');
create function pg_temp.at(p_lat double precision, p_lng double precision, p_ago interval default '0 s') returns jsonb
language sql as $$ select jsonb_build_array(jsonb_build_object('lat', p_lat, 'lng', p_lng, 'accuracy', 5,
                                                                 'recorded_at', now() - p_ago)) $$;
select ingest_location(pg_temp.at(39.7700, -86.1600));

-- ---- A: rider cancels inside the grace period: free ---------------------------------------
select set_config('request.jwt.claim.sub', :'rider', false);
select create_ride_request(39.7784,-86.1581,'1 Pickup St','Downtown',39.8084,-86.1581,'Dropoff Ave','Fall Creek',2.5,12,1500) as req \gset
select set_config('request.jwt.claim.sub', :'d2', false);
select accept_ride_request(:'req') as trip \gset
select set_config('request.jwt.claim.sub', :'rider', false);
select tests.ok((select (p ->> 'rider_free_cancel')::boolean and p ->> 'free_cancel_reason' = 'GRACE_PERIOD'
                   from trip_progress(:'trip') p), 'grace period shown');
select tests.ok(cancel_trip(:'trip') = '{"cancel_kind": "RIDER_FREE", "fee_cents": 0}', 'grace cancel is free');
select tests.ok((select status = 'CANCELLED' from ride_requests where id = :'req'), 'rider cancel withdraws the request');
reset role;

-- ---- B: driver heading away after 2 min: ghost, free even with a late fee configured -------
set role authenticated;
select set_config('request.jwt.claim.sub', :'rider', false);
select create_ride_request(39.7784,-86.1581,'1 Pickup St','Downtown',39.8084,-86.1581,'Dropoff Ave','Fall Creek',2.5,12,1500) as req \gset
select set_config('request.jwt.claim.sub', :'d2', false);
select accept_ride_request(:'req') as trip \gset
reset role;
update trips set accepted_at = now() - interval '3 minutes', payment_status = 'AUTHORIZED' where id = :'trip';
set role authenticated;
select ingest_location(pg_temp.at(39.7700, -86.1600, '150 s'));
select ingest_location(pg_temp.at(39.7650, -86.1600));            -- 550 m further away
select set_config('request.jwt.claim.sub', :'rider', false);
select tests.ok((select p ->> 'free_cancel_reason' = 'DRIVER_NOT_APPROACHING' and (p ->> 'rider_cancel_fee_cents')::int = 0
                   from trip_progress(:'trip') p), 'ghost detected on the rider screen');
select tests.ok(cancel_trip(:'trip') = '{"cancel_kind": "GHOST_DRIVER", "fee_cents": 0}', 'ghost cancel is free');
reset role;
select tests.ok((select ghost_cancel_count = 1 from driver_profiles where user_id = :'d2'), 'ghost strike recorded for review');
select tests.ok(exists (select 1 from payment_jobs where trip_id = :'trip' and action = 'CANCEL')
                and not exists (select 1 from payment_jobs where trip_id = :'trip' and action = 'CAPTURE'), 'hold released, nothing captured');

-- ---- C: driver approaching, rider cancels late: fee to the driver ---------------------------
set role authenticated;
select set_config('request.jwt.claim.sub', :'d2', false);
select ingest_location(pg_temp.at(39.7700, -86.1600));
select set_config('request.jwt.claim.sub', :'rider', false);
select create_ride_request(39.7784,-86.1581,'1 Pickup St','Downtown',39.8084,-86.1581,'Dropoff Ave','Fall Creek',2.5,12,1500) as req \gset
select set_config('request.jwt.claim.sub', :'d2', false);
select accept_ride_request(:'req') as trip \gset
reset role;
update trips set accepted_at = now() - interval '3 minutes', payment_status = 'AUTHORIZED' where id = :'trip';
set role authenticated;
select ingest_location(pg_temp.at(39.7700, -86.1600, '150 s'));
select ingest_location(pg_temp.at(39.7745, -86.1590));            -- ~500 m closer
select set_config('request.jwt.claim.sub', :'rider', false);
select tests.ok((select (p ->> 'approaching')::boolean and (p ->> 'rider_cancel_fee_cents')::int = 300
                   from trip_progress(:'trip') p), 'late fee shown before cancelling');
select tests.ok(cancel_trip(:'trip') = '{"cancel_kind": "RIDER_LATE", "fee_cents": 300}', 'late cancel charged');
select tests.ok((select total_cents = 300 from receipts where trip_id = :'trip'), 'rider gets a fee receipt');
reset role;
select tests.ok((select driver_payout_cents = 300 - (9 + 30) and payment_status = 'CAPTURE_PENDING'
                   from trips where id = :'trip'), 'driver gets the fee less processing; platform keeps none');
select id as job from payment_jobs where trip_id = :'trip' and action = 'CAPTURE' \gset
select tests.ok((_payment_job_context(:job) ->> 'capture_cents')::int = 300, 'worker captures only the fee');

-- ---- D: no-show after waiting at the pickup -------------------------------------------------
set role authenticated;
select set_config('request.jwt.claim.sub', :'d2', false);
select ingest_location(pg_temp.at(39.7783, -86.1581));
select set_config('request.jwt.claim.sub', :'rider', false);
select create_ride_request(39.7784,-86.1581,'1 Pickup St','Downtown',39.8084,-86.1581,'Dropoff Ave','Fall Creek',2.5,12,1500) as req \gset
select set_config('request.jwt.claim.sub', :'d2', false);
select accept_ride_request(:'req') as trip \gset
select tests.ok(advance_trip(:'trip', 'ARRIVED_AT_PICKUP') ->> 'ok' = 'true', 'arrived');
select tests.expect_error(format('select report_no_show(%L)', :'trip'), 'NO_SHOW_TOO_EARLY');
select tests.expect_error(format('select register_dashcam(%L, %L, true)', :'v1', 'Vantrue'), 'VEHICLE_NOT_FOUND');
select register_dashcam(:'v2', 'Vantrue N4', false);
select set_config('request.jwt.claim.sub', :'rider', false);
select tests.ok(get_waybill(:'trip') -> 'dashcam' = '{"model": "Vantrue N4", "records_audio": false}', 'rider sees the dashcam notice');
reset role;
update trips set arrived_at = now() - interval '6 minutes', payment_status = 'AUTHORIZED' where id = :'trip';
set role authenticated;
select set_config('request.jwt.claim.sub', :'rider', false);
select tests.expect_error(format('select report_no_show(%L)', :'trip'), 'TRIP_NOT_FOUND');
select set_config('request.jwt.claim.sub', :'d2', false);
select tests.ok(report_no_show(:'trip') = '{"cancel_kind": "RIDER_NO_SHOW", "fee_cents": 500}', 'no-show fee');
reset role;
select tests.ok((select driver_payout_cents = 500 - (15 + 30) from trips where id = :'trip'), 'no-show fee paid to driver');

-- ---- E: automatic ghost cancel re-posts the ride to another driver -------------------------
set role authenticated;
select set_config('request.jwt.claim.sub', :'d2', false);
select ingest_location(pg_temp.at(39.7700, -86.1600));
select set_config('request.jwt.claim.sub', :'rider', false);
select create_ride_request(39.7784,-86.1581,'1 Pickup St','Downtown',39.8084,-86.1581,'Dropoff Ave','Fall Creek',2.5,12,1500) as req \gset
select set_config('request.jwt.claim.sub', :'d2', false);
select accept_ride_request(:'req') as trip \gset
reset role;
select tests.ok(cancel_ghost_trips() = 0, 'fresh trips are left alone');
update trips set accepted_at = now() - interval '6 minutes' where id = :'trip';
select tests.ok(cancel_ghost_trips() = 1, 'stuck driver auto-cancelled');
select tests.ok((select cancel_kind = 'GHOST_AUTO' and cancellation_fee_cents = 0 from trips where id = :'trip'), 'free for the rider');
select tests.ok((select status = 'OPEN' from ride_requests where id = :'req'), 'request back on the board');
update driver_profiles set status = 'APPROVED', status_reason = null, payouts_enabled = true,
  personal_insurance_expires_on = current_date + 180, license_expires_on = current_date + 365 where user_id = :'d1';
set role authenticated;
select set_config('request.jwt.claim.sub', :'d2', false);
select tests.expect_error(format('select accept_ride_request(%L)', :'req'), 'REQUEST_UNAVAILABLE');
select set_config('request.jwt.claim.sub', :'d1', false);
select go_online(:'v1');
select ingest_location(pg_temp.at(39.7750, -86.1581));
select tests.ok(accept_ride_request(:'req') is not null, 'another driver picks up the re-posted ride');
reset role;
select tests.ok((select count(*) = 2 from trips where request_id = :'req'), 'one request, two trips (one cancelled)');

update platform_config set rider_late_cancel_fee_cents = 0;
\echo CANCELLATION TESTS PASSED
