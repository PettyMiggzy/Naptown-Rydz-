-- Dispatch: members' first dibs, closest-first offers, pass / time-out, auto-accept, members'
-- board grabs, busy areas, and Stripe subscription sync.
\set ON_ERROR_STOP 1
\set QUIET 1
\set rider '00000000-0000-0000-0000-0000000000a1'
\set rider2 '00000000-0000-0000-0000-0000000000a2'
\set rider3 '00000000-0000-0000-0000-0000000000b3'
\set m1 '00000000-0000-0000-0000-0000000000e1'
\set m2 '00000000-0000-0000-0000-0000000000e2'
\set n1 '00000000-0000-0000-0000-0000000000f1'
\set n2 '00000000-0000-0000-0000-0000000000f2'

-- Clean slate: nothing active, every earlier driver offline.
update trips set status = 'CANCELLED', cancelled_at = now() where status in ('ACCEPTED', 'ARRIVED_AT_PICKUP', 'IN_PROGRESS');
update ride_requests set status = 'CANCELLED' where status in ('OPEN', 'ACCEPTED');
update driver_sessions set ended_at = now() where ended_at is null;
update driver_locations set is_online = false;
update platform_config set dispatch_mode = 'DISPATCH';

insert into auth.users (id, raw_user_meta_data) values
  (:'m1', '{"full_name":"Mia Member"}'), (:'m2', '{"full_name":"Max Member"}'),
  (:'n1', '{"full_name":"Nat Near"}'), (:'n2', '{"full_name":"Ned Next"}'),
  (:'rider3', '{"full_name":"Rae Rider"}');

create function pg_temp.at(p_lat double precision, p_lng double precision) returns jsonb
language sql as $$ select jsonb_build_array(jsonb_build_object('lat', p_lat, 'lng', p_lng, 'accuracy', 5, 'recorded_at', now())) $$;
create function pg_temp.onboard(p_driver uuid, p_plate text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', p_driver::text, false);
  perform become_driver('US-IN');
  perform acknowledge_drug_policy();
  perform register_vehicle('Toyota', 'Corolla', 2022::smallint, 'White', p_plate);
end $$;

set role authenticated;
select pg_temp.onboard(:'m1', 'MEM001');
select pg_temp.onboard(:'m2', 'MEM002');
select pg_temp.onboard(:'n1', 'NON001');
select pg_temp.onboard(:'n2', 'NON002');
reset role;
update driver_profiles set license_verified = true, license_expires_on = current_date + 365,
  personal_insurance_verified = true, personal_insurance_expires_on = current_date + 180,
  identity_verified = true, background_check_status = 'CLEAR', payouts_enabled = true
 where user_id in (:'m1', :'m2', :'n1', :'n2');
update vehicles set registration_verified = true, registration_expires_on = current_date + 300,
  inspection_verified = true, inspection_expires_on = current_date + 300
 where driver_id in (:'m1', :'m2', :'n1', :'n2');
set role service_role;
select _set_rider_payment_method(:'rider3', 'pm_card_visa3', 'visa •••• 3333');

-- ---- Membership comes from Stripe ---------------------------------------------------------
select _sync_subscription(:'m1', 'sub_m1', 'price_member', 'active', now() + interval '30 days', false);
select _sync_subscription(:'m2', 'sub_m2', 'price_member', 'active', now() + interval '30 days', false);
select _sync_subscription(:'n2', 'sub_n2', 'price_member', 'canceled', now() - interval '1 day', false);
select tests.expect_error($$select _sync_subscription('00000000-0000-0000-0000-0000000000f1', 'sub_x', 'price_other', 'active', now(), false)$$, 'UNKNOWN_PRICE');
reset role;
select tests.ok((select stripe_price_id = 'price_member' and price_cents = 2000 from subscription_plans where audience = 'DRIVER'),
                'first Stripe price attaches to the $20 driver plan');
select tests.ok(_is_member(:'m1') and _is_member(:'m2') and not _is_member(:'n1') and not _is_member(:'n2'),
                'active subscriptions are members; canceled is not');

-- Pickup is (39.7784, -86.1581). n1 0.5 mi, n2 1.5 mi, m1 2 mi, m2 4 mi away.
set role authenticated;
select set_config('request.jwt.claim.sub', :'m1', false);
select tests.ok((select (m ->> 'is_member')::boolean and (m ->> 'price_cents')::int = 2000 and m ->> 'dispatch_mode' = 'DISPATCH'
                   from my_membership() m), 'my_membership');
select go_online((select id from vehicles where driver_id = :'m1'));
select ingest_location(pg_temp.at(39.8074, -86.1581));
select set_config('request.jwt.claim.sub', :'m2', false);
select go_online((select id from vehicles where driver_id = :'m2'));
select ingest_location(pg_temp.at(39.8364, -86.1581));
select set_config('request.jwt.claim.sub', :'n1', false);
select go_online((select id from vehicles where driver_id = :'n1'));
select ingest_location(pg_temp.at(39.77115, -86.1581));
select set_config('request.jwt.claim.sub', :'n2', false);
select go_online((select id from vehicles where driver_id = :'n2'));
select ingest_location(pg_temp.at(39.7567, -86.1581));

-- ---- 1. A member is within 3 mi: first dibs ----------------------------------------------
select set_config('request.jwt.claim.sub', :'rider', false);
select create_ride_request(39.7784,-86.1581,'1 Pickup St','Downtown',39.8084,-86.1581,'Dropoff Ave','Fall Creek',2.5,12,1500) as req \gset
reset role;
select tests.ok((select first_dibs_until > now() + interval '15 seconds' and dispatch_round = 1 from ride_requests where id = :'req'),
                'member nearby: 20 s of first dibs');
select tests.ok((select count(*) = 0 from ride_offers where request_id = :'req'), 'no offers during first dibs');
set role authenticated;
select set_config('request.jwt.claim.sub', :'n1', false);
select tests.expect_error('select * from ride_board()', 'MEMBERS_ONLY');
select tests.expect_error('select * from busy_areas()', 'MEMBERS_ONLY');
select tests.expect_error(format('select accept_ride_request(%L)', :'req'), 'OFFER_REQUIRED');
select tests.ok(my_ride_offer() is null, 'no offer yet');
select set_config('request.jwt.claim.sub', :'m2', false);
select tests.ok((select not can_accept and first_dibs_until is not null and miles_to_unlock > 0.5
                   from ride_board() where request_id = :'req'), 'member 4 mi out sees it locked during first dibs');
select tests.expect_error(format('select accept_ride_request(%L)', :'req'), 'FIRST_DIBS_NEARBY_ONLY');
select set_config('request.jwt.claim.sub', :'m1', false);
select tests.ok((select can_accept and first_dibs_until is not null from ride_board() where request_id = :'req'),
                'member 2 mi out can take it now');
reset role;

-- ---- 2. First dibs ends: offered to the closest driver, member or not ---------------------
update ride_requests set first_dibs_until = now() - interval '1 second' where id = :'req';
select tests.ok(dispatch_tick() >= 1, 'ticker runs');
select tests.ok((select driver_id = :'n1' and status = 'OFFERED' and pickup_miles = 0.5 from ride_offers where request_id = :'req'),
                'offered to the closest driver first');
set role authenticated;
select set_config('request.jwt.claim.sub', :'n1', false);
select tests.ok((select (o ->> 'seconds_left')::int between 13 and 15 and (o ->> 'request_id')::uuid = :'req'
                        and (o ->> 'est_driver_net_cents')::int > 0
                   from my_ride_offer() o), 'driver sees the offer with a 15 s countdown');
select (my_ride_offer() ->> 'offer_id')::bigint as offer1 \gset

-- ---- 3. Pass -> next closest; time-out -> next ---------------------------------------------
select decline_ride_offer(:offer1);
select tests.ok(my_ride_offer() is null, 'passed offer is gone');
reset role;
select tests.ok((select driver_id = :'n2' from ride_offers where request_id = :'req' and status = 'OFFERED'),
                'pass moves it to the next closest');
update ride_offers set expires_at = now() - interval '10 seconds' where request_id = :'req' and status = 'OFFERED';
select dispatch_tick();
select tests.ok((select status = 'EXPIRED' from ride_offers where request_id = :'req' and driver_id = :'n2'), 'time-out expires the offer');
select tests.ok((select driver_id = :'m1' from ride_offers where request_id = :'req' and status = 'OFFERED'),
                'then the next closest (a member) gets it');
set role authenticated;
select set_config('request.jwt.claim.sub', :'n2', false);
select tests.expect_error(format('select accept_ride_request(%L)', :'req'), 'OFFER_REQUIRED');
select set_config('request.jwt.claim.sub', :'m1', false);
select accept_ride_request(:'req') as trip1 \gset
reset role;
select tests.ok((select driver_id = :'m1' from trips where id = :'trip1'), 'offer accepted');
select tests.ok((select status = 'ACCEPTED' from ride_offers where request_id = :'req' and driver_id = :'m1'), 'offer settled');
select tests.ok((select count(*) = 0 from ride_offers where status = 'OFFERED'), 'no live offers left');

-- ---- 4. Auto-accept: no member nearby (m1 busy, m2 4 mi out) -> n1 takes it without a tap ---
set role authenticated;
select set_config('request.jwt.claim.sub', :'n1', false);
select tests.expect_error('select set_auto_accept(true, 100, 0, 12)', 'INVALID_AUTO_ACCEPT');
select set_auto_accept(true, 100, 500, 1);
select set_config('request.jwt.claim.sub', :'rider2', false);
select create_ride_request(39.7784,-86.1581,'2 Pickup St','Downtown',39.8084,-86.1581,'Dropoff Ave','Fall Creek',2.5,12,1500) as req2 \gset
reset role;
select tests.ok((select status = 'ACCEPTED' and first_dibs_until <= now() from ride_requests where id = :'req2'),
                'no member nearby: no first dibs, auto-accepted on posting');
select tests.ok((select driver_id = :'n1' from trips where request_id = :'req2'), 'by the closest driver whose rules it met');

-- ---- 5. A member grabs from the board while someone else holds the offer -------------------
set role authenticated;
select set_config('request.jwt.claim.sub', :'rider3', false);
select create_ride_request(39.7784,-86.1581,'3 Pickup St','Downtown',39.8084,-86.1581,'Dropoff Ave','Fall Creek',2.5,12,1500) as req3 \gset
reset role;
select tests.ok((select driver_id = :'n2' from ride_offers where request_id = :'req3' and status = 'OFFERED'), 'n2 holds the offer');
set role authenticated;
select set_config('request.jwt.claim.sub', :'m2', false);
select tests.ok((select can_accept and first_dibs_until is null from ride_board() where request_id = :'req3'), 'member sees it open');
select tests.ok((select requests_last_hour >= 3 from busy_areas() limit 1), 'busy areas for members');
select accept_ride_request(:'req3') as trip3 \gset
reset role;
select tests.ok((select status = 'WITHDRAWN' from ride_offers where request_id = :'req3' and driver_id = :'n2'),
                'member grab withdraws the other driver''s offer');

-- ---- 6. Raising starts a new round; cancelling withdraws the offer --------------------------
update trips set status = 'CANCELLED', cancelled_at = now() where id in (:'trip1', :'trip3');
update driver_profiles set auto_accept_enabled = false;
update trips set status = 'CANCELLED', cancelled_at = now() where request_id = :'req2';
-- Members out of first-dibs range so offers start at once.
update driver_locations set location = extensions.st_setsrid(extensions.st_makepoint(-86.1581, 39.8364), 4326)::extensions.geography where driver_id = :'m1';
set role authenticated;
select set_config('request.jwt.claim.sub', :'rider', false);
select create_ride_request(39.7784,-86.1581,'4 Pickup St','Downtown',39.8084,-86.1581,'Dropoff Ave','Fall Creek',2.5,12,1500) as req4 \gset
reset role;
select tests.ok((select driver_id = :'n1' from ride_offers where request_id = :'req4' and status = 'OFFERED'), 'round 1 offer to n1');
set role authenticated;
select set_config('request.jwt.claim.sub', :'n1', false);
select decline_ride_offer((my_ride_offer() ->> 'offer_id')::bigint);
reset role;
update ride_requests set created_at = now() - interval '1 hour' where id = :'req4';   -- raise allowed after a wait
set role authenticated;
select set_config('request.jwt.claim.sub', :'rider', false);
select raise_ride_request(:'req4', 1800);
reset role;
select tests.ok((select dispatch_round = 2 from ride_requests where id = :'req4'), 'raise starts round 2');
select tests.ok((select driver_id = :'n1' and round = 2 from ride_offers where request_id = :'req4' and status = 'OFFERED'),
                'the driver who passed is offered the higher fare');
set role authenticated;
select set_config('request.jwt.claim.sub', :'rider', false);
select cancel_ride_request(:'req4');
reset role;
select tests.ok((select count(*) = 0 from ride_offers where request_id = :'req4' and status = 'OFFERED'), 'cancel withdraws the offer');

-- ---- 7. Board mode switches it all off -------------------------------------------------------
update platform_config set dispatch_mode = 'BOARD';
set role authenticated;
select set_config('request.jwt.claim.sub', :'n2', false);
select tests.ok((select count(*) >= 0 from ride_board()), 'board open to everyone in BOARD mode');
reset role;
update platform_config set dispatch_mode = 'DISPATCH';

select 'dispatch tests passed' as result;
