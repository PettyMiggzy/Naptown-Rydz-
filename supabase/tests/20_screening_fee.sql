-- Driver-paid screening: prerequisites, idempotent payment marking, Checkr result mapping,
-- credit-back after N rides, and that none of the service functions are callable by users.
\set ON_ERROR_STOP 1
\set QUIET 1
grant usage on schema tests to service_role;
grant execute on all functions in schema tests to service_role;
\set d3 '00000000-0000-0000-0000-0000000000d3'
\set d2 '00000000-0000-0000-0000-0000000000d2'
insert into auth.users (id, raw_user_meta_data) values (:'d3', '{"full_name":"Sam Signup"}');

set role authenticated;
select set_config('request.jwt.claim.sub', :'d3', false);
select become_driver('US-IN');
select tests.ok((screening_status() ->> 'fee_cents')::int = 4500, 'fee shown');
select tests.ok(jsonb_array_length(screening_status() -> 'prerequisites') = 5, 'all prerequisites outstanding');
select acknowledge_drug_policy();
select register_vehicle('Ford', 'Fusion', 2019::smallint, 'Black', 'SCR111') as v3 \gset
insert into driver_documents (driver_id, kind, storage_path) values
  (:'d3', 'DRIVERS_LICENSE', 'd3/license.jpg'),
  (:'d3', 'PERSONAL_AUTO_INSURANCE', 'd3/insurance.jpg');
insert into driver_documents (driver_id, vehicle_id, kind, storage_path) values
  (:'d3', :'v3', 'VEHICLE_REGISTRATION', 'd3/reg.jpg');
select tests.expect_error($$insert into driver_documents (driver_id, kind, storage_path)
  values ('00000000-0000-0000-0000-0000000000d2', 'DRIVERS_LICENSE', 'x')$$, '%row-level security%');
select tests.ok(jsonb_array_length(screening_status() -> 'prerequisites') = 0, 'prerequisites met');
reset role;
set role service_role;
select tests.ok(_screening_context(:'d3') = '{"checkr_package": "driver_pro", "state_code": "IN", "market_id": "US-IN"}'::jsonb,
                'checkr gets the market''s package and state');
reset role;
set role authenticated;
select set_config('request.jwt.claim.sub', :'d3', false);
select tests.ok(not (screening_status() ->> 'paid')::boolean, 'not paid yet');

-- Users cannot fake payment or a clear result
select tests.expect_error(format('select _mark_screening_paid(%L, %L, 4500)', :'d3', 'pi_fake'), 'permission denied%');
select tests.expect_error($$select _apply_checkr_result('c', 'r', 'clear')$$, 'permission denied%');
select tests.expect_error('update driver_profiles set screening_fee_paid_at = now()', 'permission denied%');
reset role;

-- Webhook path (service role)
set role service_role;
select tests.ok(_mark_screening_paid(:'d3', 'pi_123', 4500), 'first payment event marks paid');
select tests.ok(not _mark_screening_paid(:'d3', 'pi_123', 4500), 'duplicate webhook is a no-op');
select _record_checkr_invitation(:'d3', 'cand_d3', 'inv_d3', 'https://apply.checkr.com/x');
select tests.ok(_apply_checkr_result('cand_d3', 'rep_1', 'consider') = :'d3'::uuid, 'result maps to driver');
reset role;
select tests.ok((select background_check_status = 'CONSIDER' and status = 'PENDING'
                   from driver_profiles where user_id = :'d3'), 'consider never auto-approves');
set role service_role;
select _apply_checkr_result('cand_d3', 'rep_1', 'failed');
reset role;
select tests.ok((select background_check_status = 'FAILED' from driver_profiles where user_id = :'d3'), 'adverse action recorded');
set role service_role;
select _apply_checkr_result('cand_d3', 'rep_1', 'clear');
reset role;
select tests.ok((select background_check_status = 'CLEAR' from driver_profiles where user_id = :'d3'), 'clear recorded');

-- Credit-back after N completed rides
update platform_config set screening_credit_after_rides = 1;
set role service_role;
select _mark_screening_paid(:'d2', 'pi_d2', 4500);
reset role;
select id as trip2 from trips where driver_id = :'d2' \gset
update trips set payment_status = 'AUTHORIZED' where id = :'trip2';
update trips set status = 'COMPLETED', completed_at = now() where id = :'trip2';
update trips set status = 'IN_PROGRESS' where id = :'trip2';
update trips set status = 'COMPLETED' where id = :'trip2';
select tests.ok((select count(*) = 1 and min(amount_cents) = 4500 from driver_credits where driver_id = :'d2'),
                'one screening credit, never duplicated');
set role authenticated;
select set_config('request.jwt.claim.sub', :'d2', false);
select tests.ok((select count(*) from driver_credits) = 1, 'driver sees own credit');
select set_config('request.jwt.claim.sub', :'d3', false);
select tests.ok((select count(*) from driver_credits) = 0, 'other drivers do not');
reset role;

\echo SCREENING TESTS PASSED
