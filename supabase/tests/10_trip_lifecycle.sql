-- End-to-end test of the compliance gate, bidding, atomic accept, state machine, PIN,
-- mileage ledger, receipts, ratings, zero-tolerance suspension and RLS.
\set ON_ERROR_STOP 1
\set QUIET 1
set client_min_messages = warning;

create schema tests;
grant usage on schema tests to anon, authenticated, service_role;
create function tests.expect_error(p_sql text, p_like text) returns void language plpgsql as $$
begin
  execute p_sql;
  raise exception 'expected error like "%" but statement succeeded: %', p_like, p_sql;
exception when others then
  if sqlerrm not like p_like then
    raise exception 'expected error like "%", got "%" from: %', p_like, sqlerrm, p_sql;
  end if;
end $$;
grant execute on function tests.expect_error(text, text) to anon, authenticated, service_role;
create function tests.ok(p boolean, p_msg text) returns void language plpgsql as $$
begin if p is not true then raise exception 'FAILED: %', p_msg; end if; end $$;
grant execute on function tests.ok(boolean, text) to anon, authenticated, service_role;

-- These suites test the open board (dispatch_mode BOARD); 70_dispatch.sql tests offers + membership.
update platform_config set dispatch_mode = 'BOARD';

select now() as t0 \gset
insert into auth.users (id, raw_user_meta_data) values
  ('00000000-0000-0000-0000-0000000000a1', '{"full_name":"Riley Rider"}'),
  ('00000000-0000-0000-0000-0000000000d1', '{"full_name":"Dana Driver"}'),
  ('00000000-0000-0000-0000-0000000000d2', '{"full_name":"Devon Driver"}'),
  ('00000000-0000-0000-0000-0000000000a2', '{"full_name":"Nora Noblesville"}');
\set rider2 '00000000-0000-0000-0000-0000000000a2'
\set rider '00000000-0000-0000-0000-0000000000a1'
\set d1 '00000000-0000-0000-0000-0000000000d1'
\set d2 '00000000-0000-0000-0000-0000000000d2'

-- ---- Driver onboarding and the compliance gate --------------------------------------------
set role authenticated;
select set_config('request.jwt.claim.sub', :'d1', false);
select become_driver('US-IN');
select acknowledge_drug_policy();
select register_vehicle('Toyota', 'Camry', 2021::smallint, 'Silver', 'abc 123') as v1 \gset
select tests.ok(cardinality(my_online_blockers()) > 0, 'unverified driver is blocked');
select tests.expect_error(format('select go_online(%L)', :'v1'), 'NOT_ELIGIBLE');
select tests.expect_error('update driver_profiles set license_verified = true', 'permission denied%');
select set_config('request.jwt.claim.sub', :'d2', false);
select become_driver('US-IN');
select acknowledge_drug_policy();
select register_vehicle('Honda', 'Accord', 2020::smallint, 'Blue', 'XYZ789') as v2 \gset
reset role;

-- Admin / webhook verification (service role)
update driver_profiles set license_verified = true, license_expires_on = current_date + 365,
  personal_insurance_verified = true, personal_insurance_expires_on = current_date + 180,
  identity_verified = true, background_check_status = 'CLEAR', payouts_enabled = true;
update vehicles set registration_verified = true, registration_expires_on = current_date + 300,
  inspection_verified = true, inspection_expires_on = current_date + 300;
select tests.ok((select bool_and(status = 'APPROVED') from driver_profiles), 'drivers auto-approved once compliant');

-- Expired insurance blocks going online even while APPROVED
update driver_profiles set personal_insurance_expires_on = current_date - 1 where user_id = :'d2';
set role authenticated;
select set_config('request.jwt.claim.sub', :'d2', false);
select tests.ok('PERSONAL_INSURANCE_EXPIRED' = any(my_online_blockers()), 'expired insurance blocks');
reset role;
update driver_profiles set personal_insurance_expires_on = current_date + 180 where user_id = :'d2';

-- Subscription gate (off by default; flip on and check)
update platform_config set driver_subscription_required = true;
set role authenticated;
select tests.ok('SUBSCRIPTION_REQUIRED' = any(my_online_blockers()), 'subscription gate');
reset role;
update platform_config set driver_subscription_required = false;

-- ---- Online: Period 1 ---------------------------------------------------------------------
set role authenticated;
select set_config('request.jwt.claim.sub', :'d1', false);
select go_online(:'v1') as s1 \gset
select tests.ok(go_online(:'v1') = :'s1'::uuid, 'go_online is idempotent');
select set_config('request.jwt.claim.sub', :'d2', false);
select go_online(:'v2') as s2 \gset
reset role;
update driver_sessions set started_at = :'t0'::timestamptz - interval '14 minutes';

set role authenticated;
select set_config('request.jwt.claim.sub', :'d1', false);
select tests.ok(ingest_location(jsonb_build_array(
  jsonb_build_object('lat', 39.7584, 'lng', -86.1581, 'accuracy', 5, 'recorded_at', :'t0'::timestamptz - interval '13 min'),
  jsonb_build_object('lat', 39.7634, 'lng', -86.1581, 'accuracy', 5, 'recorded_at', :'t0'::timestamptz - interval '12 min'),
  jsonb_build_object('lat', 39.9, 'lng', -86.1581, 'accuracy', 300, 'recorded_at', :'t0'::timestamptz - interval '11.5 min'),
  jsonb_build_object('lat', 40.0, 'lng', -86.1581, 'accuracy', 5, 'recorded_at', :'t0' ::timestamptz - interval '20 min')
)) = 1, 'period 1 while online without a trip');
select tests.ok((select count(*) from gps_breadcrumbs) = 3, 'stale point (older than 15 min) dropped');
select set_config('request.jwt.claim.sub', :'d2', false);
select ingest_location(jsonb_build_array(jsonb_build_object('lat', 39.7700, 'lng', -86.1600, 'accuracy', 5,
  'recorded_at', :'t0'::timestamptz - interval '12 min')));

-- ---- Rider posts a request ----------------------------------------------------------------
select set_config('request.jwt.claim.sub', :'rider', false);
select tests.expect_error($$select create_ride_request(39.7784,-86.1581,'Pickup St','Downtown',39.8084,-86.1581,'Dropoff Ave','Fall Creek',2.5,12,1500)$$, 'PAYMENT_METHOD_REQUIRED');
reset role;
set role service_role;
select _set_rider_payment_method(:'rider', 'pm_card_visa', 'visa •••• 4242');
select _set_rider_payment_method(:'rider2', 'pm_card_visa2', 'visa •••• 1111');
reset role;
set role authenticated;
select set_config('request.jwt.claim.sub', :'rider', false);
select tests.ok(min_bid_floor_cents(2.5) = 709 and min_bid_floor_cents(2.5, 'US-IN') = 709,
                'floor = gross_up(450 pay + 70 insurance + 138 fee (75c + 25c x 2.5 mi))');
select tests.ok(suggested_bid_cents(2.5) > 709, 'suggested above floor');
select tests.ok((select (b ->> 'driver_net_cents')::int + (b ->> 'processing_fee_cents')::int
                      + (b ->> 'insurance_fee_cents')::int + (b ->> 'platform_profit_cents')::int = 2800
                   from fare_breakdown(2800, 14) b), 'fare breakdown sums to fare');
select tests.expect_error($$select create_ride_request(39.7784,-86.1581,'Pickup St','Downtown',39.8084,-86.1581,'Dropoff Ave','Fall Creek',2.5,12,600)$$, 'BID_BELOW_FLOOR');
select tests.expect_error($$select create_ride_request(39.7784,-86.1581,'Pickup St','Downtown',39.8084,-86.1581,'Dropoff Ave','Fall Creek',0.5,12,900)$$, 'EST_MILES_TOO_LOW');
select create_ride_request(39.7784,-86.1581,'Pickup St','Downtown',39.8084,-86.1581,'Dropoff Ave','Fall Creek',2.5,12,1500) as req \gset
select tests.expect_error($$select create_ride_request(39.7784,-86.1581,'P','D',39.8084,-86.1581,'X','Y',2.5,12,1500)$$, 'REQUEST_ALREADY_OPEN');
select tests.ok((select count(*) from ride_requests) = 1, 'rider sees own request');

-- ---- Bid board and atomic accept ----------------------------------------------------------
select set_config('request.jwt.claim.sub', :'d1', false);
select tests.ok((select count(*) from ride_requests) = 0, 'drivers cannot read raw requests');
select tests.ok((select count(*) from ride_board()) = 1, 'request on board');
select tests.ok((select pickup_miles = 1.0 from ride_board()), 'live position ignores inaccurate/stale fixes');
select tests.ok((select approx_pickup_lat = 39.78 and can_accept and miles_to_unlock = 0
                     and est_driver_net_cents = 1500 - (44 + 30) - 138 - ceil((2.5 + 1.0400) * 28)
                   from ride_board()), 'pickup approximate; nearby ride unlocked; net of all fees');

-- A ride 20+ miles away shows on the board but can't be accepted.
select set_config('request.jwt.claim.sub', :'rider2', false);
select create_ride_request(40.0456,-86.0086,'Noblesville Sq','Noblesville',40.0600,-86.0200,'Home','Noblesville',1.5,6,1200) as far_req \gset
select set_config('request.jwt.claim.sub', :'d1', false);
select tests.ok((select not can_accept and miles_to_unlock > 15 from ride_board() where request_id = :'far_req'),
                'far ride visible but locked');
select tests.ok((select can_accept from ride_board() order by pickup_miles limit 1), 'unlocked rides sort first');
select tests.expect_error(format('select accept_ride_request(%L)', :'far_req'), 'OUTSIDE_ACCEPT_RADIUS');
select accept_ride_request(:'req') as trip \gset
select set_config('request.jwt.claim.sub', :'d2', false);
select tests.expect_error(format('select accept_ride_request(%L)', :'req'), 'REQUEST_UNAVAILABLE');
select tests.ok((select count(*) from ride_board() where request_id = :'req') = 0, 'accepted request leaves board');
select tests.ok((select count(*) from trips) = 0, 'other driver cannot see the trip');

select set_config('request.jwt.claim.sub', :'d1', false);
select tests.ok((select count(*) from trip_secrets) = 0, 'driver cannot read the pickup PIN');
select tests.expect_error('select go_offline()', 'ACTIVE_TRIP');
select set_config('request.jwt.claim.sub', :'rider', false);
select pickup_pin as pin from trip_secrets \gset
select tests.ok(:'pin' ~ '^\d{4}$', 'rider sees 4-digit PIN');
select tests.ok((get_waybill(:'trip') -> 'vehicle' ->> 'plate') = 'ABC123', 'waybill shows plate');
select tests.ok((get_waybill(:'trip') -> 'driver' ->> 'first_name') = 'Dana', 'waybill shows driver');
reset role;
update trips set accepted_at = :'t0'::timestamptz - interval '11 min';

-- ---- Period 2: en route to pickup ---------------------------------------------------------
set role authenticated;
select set_config('request.jwt.claim.sub', :'d1', false);
select tests.ok(ingest_location(jsonb_build_array(
  jsonb_build_object('lat', 39.7634, 'lng', -86.1581, 'accuracy', 5, 'recorded_at', :'t0'::timestamptz - interval '10 min'))) = 2, 'period 2 after accept');
select tests.ok((advance_trip(:'trip', 'ARRIVED_AT_PICKUP') ->> 'error') = 'NOT_AT_PICKUP', 'must be near pickup to arrive');
select tests.expect_error(format('select advance_trip(%L, %L)', :'trip', 'IN_PROGRESS'), 'INVALID_TRANSITION');
select ingest_location(jsonb_build_array(
  jsonb_build_object('lat', 39.7709, 'lng', -86.1581, 'accuracy', 5, 'recorded_at', :'t0'::timestamptz - interval '9 min'),
  jsonb_build_object('lat', 39.7784, 'lng', -86.1581, 'accuracy', 5, 'recorded_at', :'t0'::timestamptz - interval '8 min')));
select tests.ok((advance_trip(:'trip', 'ARRIVED_AT_PICKUP') ->> 'ok')::boolean, 'arrived');

-- Rider cannot drive the state machine
select set_config('request.jwt.claim.sub', :'rider', false);
select tests.expect_error(format('select advance_trip(%L, %L, %L)', :'trip', 'IN_PROGRESS', :'pin'), 'TRIP_NOT_FOUND');

-- ---- Payment hold gate, PIN check and Period 3 -------------------------------------------
select set_config('request.jwt.claim.sub', :'d1', false);
select tests.expect_error(format('select advance_trip(%L, %L, %L)', :'trip', 'IN_PROGRESS', :'pin'), 'PAYMENT_NOT_AUTHORIZED');
reset role;
set role service_role;
select tests.ok(_record_trip_payment(:'trip', 'pi_trip1', 'AUTHORIZED') = 'ARRIVED_AT_PICKUP', 'hold recorded');
reset role;
set role authenticated;
select set_config('request.jwt.claim.sub', :'d1', false);
select tests.ok((advance_trip(:'trip', 'IN_PROGRESS', case when :'pin' = '0000' then '1111' else '0000' end) ->> 'attempts_left')::int = 4, 'wrong PIN counted');
select tests.ok((advance_trip(:'trip', 'IN_PROGRESS', :'pin') ->> 'status') = 'IN_PROGRESS', 'right PIN starts trip');
reset role;
update trips set picked_up_at = :'t0'::timestamptz - interval '7 min';
set role authenticated;
select set_config('request.jwt.claim.sub', :'d1', false);
select tests.ok(ingest_location(jsonb_build_array(
  jsonb_build_object('lat', 39.7784, 'lng', -86.1581, 'accuracy', 5, 'recorded_at', :'t0'::timestamptz - interval '6 min'),
  jsonb_build_object('lat', 39.7884, 'lng', -86.1581, 'accuracy', 5, 'recorded_at', :'t0'::timestamptz - interval '5 min'),
  jsonb_build_object('lat', 39.7984, 'lng', -86.1581, 'accuracy', 5, 'recorded_at', :'t0'::timestamptz - interval '4 min'),
  jsonb_build_object('lat', 39.8084, 'lng', -86.1581, 'accuracy', 5, 'recorded_at', :'t0'::timestamptz - interval '3 min'))) = 3, 'period 3 in progress');
select tests.ok((advance_trip(:'trip', 'COMPLETED') ->> 'ok')::boolean, 'completed');
select tests.expect_error(format('select advance_trip(%L, %L)', :'trip', 'COMPLETED'), 'INVALID_TRANSITION');

-- ---- Ledger, fees, receipt ----------------------------------------------------------------
select period1_miles, period2_miles, period3_miles from trips, driver_sessions where false; -- shape check
select tests.ok((select abs(period3_miles - 2.072) < 0.01 and abs(period2_miles - 1.036) < 0.01 from trips),
                'P2/P3 miles from breadcrumbs');
select tests.ok((select insurance_fee_cents = ceil((period2_miles + period3_miles) * 28)
                    and driver_payout_cents = fare_cents - processing_fee_cents - insurance_fee_cents - platform_profit_cents
                    and platform_profit_cents = 138 and processing_fee_cents = 74 from trips), 'fees settled (fee from 2.5 est. miles)');
select tests.ok((select count(*) from tnc_period_ledger where trip_id = :'trip') = 2, 'ledger rows for P2 and P3');
select tests.ok((select (line_items ->> 'trip_miles')::numeric > 2 from receipts), 'receipt issued');
select rate_trip(:'trip', 5::smallint, 'Great');
select tests.expect_error(format('select rate_trip(%L, 5::smallint)', :'trip'), '%duplicate key%');
select set_config('request.jwt.claim.sub', :'rider', false);
select rate_trip(:'trip', 4::smallint);
select tests.ok((select count(*) from receipts) = 1, 'rider sees receipt');
select tests.ok((select count(*) from gps_breadcrumbs) = 0, 'rider cannot read raw breadcrumbs');
select tests.expect_error('update profiles set rider_rating_avg = 5', 'permission denied%');
reset role;
select tests.ok((select rating_avg = 4 from driver_profiles where user_id = :'d1'), 'driver rating updated');
select tests.ok((select rider_rating_avg = 5 from profiles where id = :'rider'), 'rider rating updated');

-- ---- Offline closes Period 1 --------------------------------------------------------------
set role authenticated;
select set_config('request.jwt.claim.sub', :'d1', false);
select go_offline();
select tests.ok((select abs(miles - 0.345) < 0.01 from tnc_period_ledger where period = 1),
                'P1 miles: accurate fixes only, segment into first P2 point counted as P1');

-- Offline browse mode: board sorted from the phone's position, but nothing can be accepted.
select tests.ok((select count(*) from ride_board()) = 0, 'offline with no position: empty board');
select tests.ok((select bool_and(not can_accept) and count(*) = 1 from ride_board(40.05, -86.01)), 'offline browse never unlocks');
select tests.expect_error(format('select accept_ride_request(%L)', :'far_req'), 'NOT_ONLINE');
select set_config('request.jwt.claim.sub', :'rider2', false);
select cancel_ride_request(:'far_req');

-- ---- Public share link and anon lockdown --------------------------------------------------
reset role;
select share_token as tok from trips \gset
set role anon;
select tests.ok((get_shared_trip(:'tok') ->> 'plate') = 'ABC123', 'share link works for anon');
select tests.expect_error('select count(*) from trips', 'permission denied%');
select tests.expect_error($$select create_ride_request(39.7,-86.1,'a','b',39.8,-86.1,'c','d',9,10,9000)$$, 'permission denied%');
select tests.expect_error('select _close_trip(gen_random_uuid())', 'permission denied%');
reset role;

-- ---- Zero tolerance: intoxication report suspends the driver ------------------------------
set role authenticated;
select set_config('request.jwt.claim.sub', :'rider', false);
select report_safety_issue(:'trip', 'INTOXICATION', 'Smelled alcohol');
select tests.expect_error('select _end_session(gen_random_uuid(), ''x'')', 'permission denied%');
reset role;
select tests.ok((select status = 'SUSPENDED' from driver_profiles where user_id = :'d1'), 'driver suspended');
set role authenticated;
select set_config('request.jwt.claim.sub', :'d1', false);
select tests.expect_error(format('select go_online(%L)', :'v1'), 'NOT_ELIGIBLE');

-- ---- Driver cancels: request returns to the board -----------------------------------------
select set_config('request.jwt.claim.sub', :'rider', false);
select create_ride_request(39.7784,-86.1581,'Pickup St','Downtown',39.8084,-86.1581,'Dropoff Ave','Fall Creek',2.5,12,1200) as req2 \gset
select set_config('request.jwt.claim.sub', :'d2', false);
select accept_ride_request(:'req2') as trip2 \gset
select tests.ok(cancel_trip(:'trip2', 'Flat tire') ->> 'cancel_kind' = 'DRIVER', 'driver cancel is free');
select tests.ok((select count(*) from ride_board()) = 0, 'the driver who backed out no longer sees it');
select tests.expect_error(format('select accept_ride_request(%L)', :'req2'), 'REQUEST_UNAVAILABLE');
select set_config('request.jwt.claim.sub', :'rider', false);
select tests.ok((select status = 'OPEN' from ride_requests where id = :'req2'), 'driver cancel reopens request');
select set_config('request.jwt.claim.sub', :'d2', false);
select tests.ok((select count(*) from tnc_period_ledger where trip_id = :'trip2' and period = 2) = 1, 'cancelled trip still logs P2');
reset role;

-- ---- Stale-session sweeper ----------------------------------------------------------------
update ride_requests set status = 'CANCELLED' where status = 'OPEN';
select tests.ok(close_stale_sessions(interval '1 minute') = 1, 'stale session closed');

\echo ALL TESTS PASSED
