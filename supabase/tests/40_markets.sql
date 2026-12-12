-- Markets: Indiana live statewide, other states waitlisted, per-market overrides, and that
-- drivers and requests stay inside their market.
\set ON_ERROR_STOP 1
\set QUIET 1
\set rider '00000000-0000-0000-0000-0000000000a1'
\set d1 '00000000-0000-0000-0000-0000000000d1'
\set d4 '00000000-0000-0000-0000-0000000000d4'
\set r3 '00000000-0000-0000-0000-0000000000a3'

-- ---- Seed and lookups -----------------------------------------------------------------------
select tests.ok((select count(*) = 56 and count(*) filter (where status = 'LIVE') = 1 from markets), '56 markets, one live');
select tests.ok((select status = 'LIVE' from markets where id = 'US-IN'), 'Indiana live');

set role anon;
select tests.ok(market_at(39.7684, -86.1581) ->> 'market_id' = 'US-IN', 'Indianapolis in Indiana');
select tests.ok(market_at(38.0, -87.57) ->> 'market_id' = 'US-IN', 'Evansville in Indiana');
select tests.ok(market_at(41.5934, -87.3464) ->> 'market_id' = 'US-IN', 'Gary in Indiana');
select tests.ok(market_at(38.2527, -85.7585) ->> 'market_id' = 'US-KY', 'Louisville is Kentucky, across the river');
select tests.ok(market_at(41.6156, -87.5295) ->> 'status' = 'WAITLIST', 'Calumet City IL waitlisted');
select tests.ok(market_at(41.8781, -87.6298) ->> 'market_id' = 'US-IL', 'Chicago in Illinois');
select tests.ok(market_at(30.0, -40.0) ->> 'status' = 'OUTSIDE_SERVICE_AREA', 'mid-Atlantic is nowhere');
select tests.expect_error('select join_waitlist(''RIDER'', 41.8781, -87.6298)', 'permission denied%');
select tests.expect_error('select count(*) from markets', 'permission denied%');
reset role;

-- ---- Requests outside Indiana -----------------------------------------------------------------
insert into auth.users (id, raw_user_meta_data) values
  (:'r3', '{"full_name":"Chris Chicago"}'), (:'d4', '{"full_name":"Ohio Driver"}');
set role service_role;
select _set_rider_payment_method(:'r3', 'pm_card_visa3', 'visa •••• 3333');
reset role;
set role authenticated;
select set_config('request.jwt.claim.sub', :'r3', false);
select tests.expect_error($$select create_ride_request(41.8781,-87.6298,'Loop','Loop',41.90,-87.63,'N','Gold Coast',2.0,10,2000)$$,
                          'MARKET_NOT_LIVE');
select tests.expect_error($$select create_ride_request(30.0,-40.0,'Sea','Sea',30.01,-40.0,'Sea','Sea',1.0,10,2000)$$,
                          'OUTSIDE_SERVICE_AREA');
select tests.ok((select (w ->> 'market_id') = 'US-IL' and (w ->> 'waitlist_size')::int = 1
                   from join_waitlist('RIDER', 41.8781, -87.6298) w), 'Chicago rider joins the Illinois waitlist');
select join_waitlist('RIDER', 41.8781, -87.6298);   -- idempotent
select tests.ok((select count(*) = 1 from market_waitlist), 'one waitlist entry, own rows only');
select tests.expect_error('select join_waitlist(''RIDER'', 39.7684, -86.1581)', 'MARKET_ALREADY_LIVE');
select tests.expect_error('select join_waitlist(''ADMIN'', 41.8781, -87.6298)', 'INVALID_ROLE');

-- ---- Waitlist-state driver: can sign up, can't pay for screening or go online ---------------
select set_config('request.jwt.claim.sub', :'d4', false);
select tests.expect_error('select become_driver(''US-ZZ'')', 'UNKNOWN_MARKET');
select become_driver('US-OH');
select tests.ok('MARKET_NOT_LIVE' = any(my_online_blockers()), 'Ohio driver blocked until Ohio launches');
select tests.ok(screening_status() -> 'prerequisites' ? 'MARKET_NOT_LIVE', 'no screening fee before launch');
reset role;

-- ---- Ledger and trips are tagged with the market --------------------------------------------
select tests.ok((select bool_and(market_id = 'US-IN') from tnc_period_ledger), 'ledger rows tagged US-IN');
select tests.ok((select bool_and(market_id = 'US-IN') from trips), 'trips tagged US-IN');

-- ---- Per-market overrides --------------------------------------------------------------------
update markets set config_overrides = '{"platform_profit_cents": 250, "insurance_rate_cents_per_mile": 31}' where id = 'US-IN';
select tests.ok(min_bid_floor_cents(2.5, 'US-IN') <> min_bid_floor_cents(2.5), 'override changes the market floor');
select tests.ok((_cfg('US-IN')).platform_profit_cents = 250 and (_cfg()).platform_profit_cents = 300
                and (_cfg('US-IN')).accept_radius_miles = 5, 'overrides merge onto defaults');
select tests.expect_error($$update markets set config_overrides = '{"platform_profit": 1}' where id = 'US-IN'$$, 'UNKNOWN_CONFIG_KEY');
select tests.expect_error($$update markets set config_overrides = '{"id": false}' where id = 'US-IN'$$, 'UNKNOWN_CONFIG_KEY');
select tests.expect_error($$update markets set config_overrides = '{"accept_radius_miles": "far"}' where id = 'US-IN'$$, '%invalid input syntax%');
select tests.expect_error($$update markets set config_overrides = '{"platform_profit_cents": -5}' where id = 'US-IN'$$, 'NEGATIVE_CONFIG_VALUE');
update markets set config_overrides = '{}' where id = 'US-IN';

-- A city can sit inside its state with its own rules.
insert into markets (id, name, state_code, kind, priority, status, boundary, config_overrides)
values ('US-IN-TEST', 'Downtown test zone', 'IN', 'CITY', 10, 'LIVE',
        extensions.st_multi(extensions.st_makeenvelope(-86.20, 39.74, -86.12, 39.80, 4326)), '{"accept_radius_miles": 2}');
set role anon;
select tests.ok(market_at(39.7684, -86.1581) ->> 'market_id' = 'US-IN-TEST', 'city market wins inside its zone');
select tests.ok(market_at(39.9, -86.1581) ->> 'market_id' = 'US-IN', 'state market outside the zone');
reset role;
delete from markets where id = 'US-IN-TEST';

\echo MARKETS TESTS PASSED
