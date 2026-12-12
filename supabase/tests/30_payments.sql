-- Payment outbox: jobs enqueued by trip/credit events, claim/complete/backoff, worker context,
-- declined-card handling, Stripe account linking, and that users can't see or touch any of it.
\set ON_ERROR_STOP 1
\set QUIET 1
\set rider '00000000-0000-0000-0000-0000000000a1'
\set d1 '00000000-0000-0000-0000-0000000000d1'
\set d2 '00000000-0000-0000-0000-0000000000d2'

select id as trip1 from trips where driver_id = :'d1' \gset
select tests.ok((select array_agg(action::text order by action) = array['AUTHORIZE', 'CAPTURE']
                   from payment_jobs where trip_id = :'trip1'), 'completed trip queued AUTHORIZE then CAPTURE');
select tests.ok((select count(*) = 1 from payment_jobs where action = 'PAY_CREDIT'), 'screening credit queued for transfer');

set role authenticated;
select set_config('request.jwt.claim.sub', :'d1', false);
select tests.expect_error('select count(*) from payment_jobs', 'permission denied%');
select tests.expect_error('select _claim_payment_jobs(5)', 'permission denied%');
select tests.expect_error(format('select _record_trip_payment(%L, %L, %L)', :'trip1', 'pi_x', 'CAPTURED'), 'permission denied%');
select tests.expect_error('update profiles set default_payment_method_id = ''pm_x''', 'permission denied%');
reset role;

-- ---- Claim / complete / backoff -----------------------------------------------------------
set role service_role;
select count(*) as claimed from _claim_payment_jobs(100) \gset
select tests.ok(:claimed >= 5, 'claims all due jobs');
select tests.ok((select count(*) from _claim_payment_jobs(100)) = 0, 'claimed jobs are not handed out twice');
reset role;
select id as auth_job from payment_jobs where trip_id = :'trip1' and action = 'AUTHORIZE' \gset
select id as cap_job from payment_jobs where trip_id = :'trip1' and action = 'CAPTURE' \gset
select id as credit_job from payment_jobs where action = 'PAY_CREDIT' \gset
set role service_role;
select _complete_payment_job(:auth_job, true);
select _complete_payment_job(:cap_job, false, 'stripe timeout', true);
select _complete_payment_job(:credit_job, false, 'card_declined', false);
reset role;
select tests.ok((select status = 'DONE' from payment_jobs where id = :auth_job), 'ok -> DONE');
select tests.ok((select status = 'PENDING' and run_after > now() and last_error = 'stripe timeout'
                   from payment_jobs where id = :cap_job), 'retryable error -> PENDING with backoff');
select tests.ok((select status = 'FAILED' from payment_jobs where id = :credit_job), 'permanent error -> FAILED');
update payment_jobs set updated_at = now() - interval '10 minutes', status = 'RUNNING' where id = :cap_job;
set role service_role;
select tests.ok((select count(*) = 1 from _claim_payment_jobs(100)), 'abandoned RUNNING job is reclaimed');

-- ---- Worker context and Stripe account linking --------------------------------------------
select _set_driver_stripe_account(:'d1', 'acct_d1');
select _set_driver_stripe_account(:'d1', 'acct_d1');  -- idempotent
select tests.expect_error(format('select _set_driver_stripe_account(%L, %L)', :'d1', 'acct_other'), 'STRIPE_ACCOUNT_CONFLICT');
select tests.ok((select c ->> 'payment_method_id' = 'pm_card_visa' and c ->> 'driver_account_id' = 'acct_d1'
                        and (c ->> 'fare_cents')::int = 1500
                        and (c ->> 'driver_payout_cents')::int = (select driver_payout_cents from trips where id = :'trip1')
                   from _payment_job_context(:cap_job) c), 'capture context has fare, payout, card, destination');
select _set_payouts_enabled('acct_d1', false);
reset role;
select tests.ok((select not payouts_enabled from driver_profiles where user_id = :'d1'), 'account.updated toggles payouts');

-- ---- Recording outcomes -------------------------------------------------------------------
set role service_role;
select _record_trip_payment(:'trip1', 'pi_trip1', 'CAPTURED');
select _record_trip_payment(:'trip1', 'pi_trip1', 'AUTHORIZED');
reset role;
select tests.ok((select payment_status = 'CAPTURED' from trips where id = :'trip1'), 'never moves back from CAPTURED');

-- ---- Declined card before pickup cancels the trip -----------------------------------------
set role authenticated;
select set_config('request.jwt.claim.sub', :'d2', false);
select go_online(v.id) from vehicles v where v.driver_id = :'d2';
select ingest_location(jsonb_build_array(jsonb_build_object('lat', 39.7790, 'lng', -86.1581, 'accuracy', 5, 'recorded_at', now())));
select set_config('request.jwt.claim.sub', :'rider', false);
select create_ride_request(39.7784,-86.1581,'Pickup St','Downtown',39.8084,-86.1581,'Dropoff Ave','Fall Creek',2.5,12,1300) as req3 \gset
select set_config('request.jwt.claim.sub', :'d2', false);
select accept_ride_request(:'req3') as trip3 \gset
reset role;
select tests.ok((select count(*) = 1 from payment_jobs where trip_id = :'trip3' and action = 'AUTHORIZE'), 'accept queues AUTHORIZE');
set role service_role;
select _payment_authorization_failed(:'trip3', 'card_declined');
reset role;
select tests.ok((select status = 'CANCELLED' and cancel_reason = 'PAYMENT_FAILED: card_declined' and payment_status = 'FAILED'
                   from trips where id = :'trip3'), 'declined card cancels trip');
select tests.ok((select status = 'CANCELLED' from ride_requests where id = :'req3'), 'request closed, rider must fix card');
select tests.ok((select count(*) = 1 from payment_jobs where trip_id = :'trip3' and action = 'CANCEL'), 'CANCEL queued to release any hold');
select tests.ok((select count(*) = 1 from tnc_period_ledger where trip_id = :'trip3' and period = 2), 'Period 2 still logged');
set role service_role;
select tests.ok(_record_trip_payment(:'trip3', 'pi_late', 'AUTHORIZED') = 'CANCELLED', 'late hold reports CANCELLED so worker releases it');
reset role;
set role authenticated;
select set_config('request.jwt.claim.sub', :'d2', false);
select tests.ok(go_online(v.id) is not null, 'driver can keep working') from vehicles v where v.driver_id = :'d2';
reset role;

\echo PAYMENT TESTS PASSED
