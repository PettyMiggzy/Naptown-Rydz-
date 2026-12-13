-- A rider who needs a wheelchair-accessible vehicle is told about alternatives, and it's recorded.
\set ON_ERROR_STOP 1
\set QUIET 1
\set rider '00000000-0000-0000-0000-0000000000a1'
set role authenticated;
select set_config('request.jwt.claim.sub', :'rider', false);
select request_wheelchair_accessible(39.7684, -86.1581, 'Downtown') as r \gset
select tests.ok((:'r'::jsonb ->> 'available')::boolean = false
                and :'r'::jsonb ->> 'market_id' = 'US-IN'
                and jsonb_array_length(:'r'::jsonb -> 'alternatives') = 2
                and :'r'::jsonb -> 'alternatives' -> 0 ->> 'phone' = '317-917-8747', 'Indianapolis: alternatives shown');
select request_wheelchair_accessible(39.7684, -86.1581, 'Downtown') as r2 \gset
select tests.ok(jsonb_array_length(:'r2'::jsonb -> 'alternatives') = 2, 'asking again still shows alternatives');
select tests.ok((request_wheelchair_accessible(30.0, -40.0) ->> 'market_id') is null
                and jsonb_array_length(request_wheelchair_accessible(30.0, -40.0) -> 'alternatives') = 0,
                'outside every market: no market, empty list');
select tests.expect_error('select request_wheelchair_accessible(null, -86.1)', '%INVALID_LOCATION%');
select tests.expect_error('select * from wav_requests', 'permission denied%');
reset role;
select tests.ok((select count(*) = 1 from wav_requests where rider_id = :'rider' and market_id = 'US-IN'
                   and pickup_area = 'Downtown' and not wav_available and alternatives_shown = 2),
                'request recorded once per 10 minutes');
set role anon;
select tests.expect_error('select request_wheelchair_accessible(39.7684, -86.1581)', 'permission denied%');
reset role;
-- A city market with no list of its own falls back to its state's.
insert into markets (id, name, state_code, kind, priority, status, boundary)
values ('US-IN-WAV', 'WAV test zone', 'IN', 'CITY', 5, 'LIVE',
        extensions.st_multi(extensions.st_makeenvelope(-86.30, 39.60, -86.28, 39.62, 4326)));
set role authenticated;
select tests.ok((select r ->> 'market_id' = 'US-IN-WAV' and jsonb_array_length(r -> 'alternatives') = 2
                   from request_wheelchair_accessible(39.61, -86.29) r), 'city market uses the state list');
reset role;
delete from markets where id = 'US-IN-WAV';
