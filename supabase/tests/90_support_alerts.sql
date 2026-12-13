-- A safety report queues an email to support; the worker claims and settles it.
\set ON_ERROR_STOP 1
\set QUIET 1
\set rider '00000000-0000-0000-0000-0000000000a1'
select id as trip from trips where rider_id = :'rider' order by created_at desc limit 1 \gset
set role authenticated;
select set_config('request.jwt.claim.sub', :'rider', false);
select report_safety_issue(:'trip', 'HARASSMENT', 'Driver kept asking for my number', 39.7784, -86.1581) as rep \gset
select tests.expect_error('select * from support_alerts', 'permission denied%');
reset role;
select tests.ok((select subject like '[Crüz SAFETY] Harassment%' and body like '%A rider filed a safety report.%'
                        and body like '%Driver kept asking%' and body like '%maps.google.com/?q=39.7784%'
                   from support_alerts order by id desc limit 1), 'safety report queues an alert');
set role service_role;
select id as alert from _claim_support_alerts(10) order by id desc limit 1 \gset
select tests.ok((select count(*) = 0 from _claim_support_alerts(10)), 'claimed alerts are not handed out twice');
select _complete_support_alert(:alert, false, 'smtp down');
select _complete_support_alert(:alert, true);
reset role;
select tests.ok((select sent_at is not null and last_error is null and attempts = 1 from support_alerts where id = :alert), 'alert settled');
