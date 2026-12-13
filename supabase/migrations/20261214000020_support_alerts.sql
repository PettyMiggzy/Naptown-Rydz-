-- Safety reports email support@gocruz.app. A trigger queues an alert in support_alerts; the
-- support-alerts Edge Function (pg_cron every minute, x-worker-secret) sends it over SMTP and
-- marks it sent. A failed send is retried with backoff, so a report is never silently lost.

create table public.support_alerts (
  id bigint generated always as identity primary key,
  kind text not null,
  subject text not null,
  body text not null,
  created_at timestamptz not null default now(),
  next_try_at timestamptz not null default now(),
  attempts integer not null default 0,
  sent_at timestamptz,
  last_error text
);
create index support_alerts_pending on public.support_alerts (next_try_at) where sent_at is null;
alter table public.support_alerts enable row level security;   -- no policies: service role only

create function public._queue_safety_alert() returns trigger
language plpgsql security definer set search_path = public, extensions as $$
declare
  t public.trips;
  v_role text;
  v_label text := case new.kind
    when 'INTOXICATION' then 'Impaired driver or rider'
    when 'UNSAFE_DRIVING' then 'Unsafe driving'
    when 'HARASSMENT' then 'Harassment'
    when 'WRONG_DRIVER_OR_VEHICLE' then 'Wrong driver or car'
    else 'Other safety issue' end;
begin
  if new.trip_id is not null then select * into t from public.trips where id = new.trip_id; end if;
  v_role := case when t.id is null then 'user' when new.reporter_id = t.rider_id then 'rider' else 'driver' end;
  insert into public.support_alerts (kind, subject, body)
  values ('SAFETY_REPORT',
          format('[Crüz SAFETY] %s%s', v_label, case when new.auto_action is not null then ' (' || new.auto_action || ')' else '' end),
          concat_ws(E'\n',
            format('A %s filed a safety report.', v_role),
            format('Type: %s', v_label),
            format('When: %s (Indiana time)', to_char(new.created_at at time zone 'America/Indiana/Indianapolis', 'Mon DD, YYYY HH12:MI AM')),
            case when new.auto_action is not null then format('Automatic action: %s', new.auto_action) end,
            case when t.id is not null then format('Trip: %s (status %s)', t.id, t.status) end,
            format('Reporter account: %s', new.reporter_id),
            case when new.subject_id is not null then format('Reported account: %s', new.subject_id) end,
            case when new.location is not null then format('Location: https://maps.google.com/?q=%s,%s',
              round(st_y(new.location::geometry)::numeric, 5), round(st_x(new.location::geometry)::numeric, 5)) end,
            '',
            'What they wrote:',
            coalesce(nullif(new.details, ''), '(nothing written)'),
            '',
            format('Report id: %s. Look it up in Supabase: table safety_reports.', new.id)));
  return new;
end $$;

create trigger safety_reports_alert after insert on public.safety_reports
  for each row execute function public._queue_safety_alert();

-- The worker claims due alerts (skip-locked, so two runs never send the same one).
create function public._claim_support_alerts(p_limit integer default 10)
returns setof public.support_alerts
language sql security definer set search_path = public as $$
  update public.support_alerts a
     set attempts = a.attempts + 1,
         next_try_at = now() + make_interval(mins => least(60, (2 ^ a.attempts)::int))
   where a.id in (select id from public.support_alerts
                   where sent_at is null and next_try_at <= now() and attempts < 20
                   order by id limit p_limit for update skip locked)
  returning a.*
$$;

create function public._complete_support_alert(p_id bigint, p_ok boolean, p_error text default null) returns void
language sql security definer set search_path = public as $$
  update public.support_alerts
     set sent_at = case when p_ok then now() end, last_error = case when p_ok then null else left(p_error, 1000) end
   where id = p_id
$$;

revoke execute on function public._queue_safety_alert(), public._claim_support_alerts(integer),
  public._complete_support_alert(bigint, boolean, text) from public, anon, authenticated;
grant execute on function public._claim_support_alerts(integer), public._complete_support_alert(bigint, boolean, text) to service_role;
