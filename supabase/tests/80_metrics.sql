-- Daily metrics match the raw tables.
\set ON_ERROR_STOP 1
\set QUIET 1
select (now() at time zone 'America/Indiana/Indianapolis')::date as today \gset
select capture_recent_metrics();
select tests.ok((select count(*) = 2 from metrics_daily), 'today and yesterday captured');
select tests.ok((select trips_completed = (select count(*) from trips where status = 'COMPLETED'
                   and (completed_at at time zone 'America/Indiana/Indianapolis')::date = :'today')
                   from metrics_daily where day = :'today'), 'completed trips counted');
select tests.ok((select requests = (select count(*) from ride_requests
                   where (created_at at time zone 'America/Indiana/Indianapolis')::date = :'today')
                   and requests_filled <= requests and fill_rate_pct between 0 and 100
                   from metrics_daily where day = :'today'), 'requests and fill rate');
select tests.ok((select cruz_fee_cents = (select sum(platform_profit_cents) from trips where status = 'COMPLETED'
                   and (completed_at at time zone 'America/Indiana/Indianapolis')::date = :'today')
                   from metrics_daily where day = :'today'), 'Crüz fee summed');
select tests.ok((select offers_made > 0 and offers_passed > 0 and offers_timed_out > 0 and members_active >= 2
                   and new_drivers >= 6 and driver_online_hours > 0
                   from metrics_daily where day = :'today'), 'offers, members, drivers, online hours');
select tests.ok((select (k -> 'this_period' ->> 'trips_completed')::int > 0 and k ? 'all_time' from kpi_summary(7) k), 'kpi summary');
set role authenticated;
select tests.expect_error('select kpi_summary(7)', 'permission denied%');
select tests.expect_error('select * from metrics_daily', 'permission denied%');
reset role;
