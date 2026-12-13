-- Wheelchair-accessible vehicle (WAV) requests. Indiana requires a TNC to let a rider say, when
-- requesting a ride, that they need a wheelchair-accessible vehicle, and if it can't provide one,
-- to tell the rider about an alternative wheelchair-accessible service (IC 8-2.1-19.1; DOR GB #301).
-- Crüz drivers use their own cars and none are registered as wheelchair-accessible yet, so every
-- request gets the market's list of alternatives. Each request is logged for compliance records.

alter table public.markets
  add column wav_alternatives jsonb not null default '[]'
    check (jsonb_typeof(wav_alternatives) = 'array');

comment on column public.markets.wav_alternatives is
  'Wheelchair-accessible services shown to riders who ask for a WAV: [{name, area, phone, url, note}].';

update public.markets set wav_alternatives = jsonb_build_array(
  jsonb_build_object(
    'name', 'IndyGo Access',
    'area', 'Indianapolis (Marion County)',
    'phone', '317-917-8747',
    'url', 'https://www.indygo.net/access',
    'note', 'IndyGo''s wheelchair-accessible paratransit. Riders need to apply and be approved first.'),
  jsonb_build_object(
    'name', 'Indiana 211',
    'area', 'All of Indiana',
    'phone', '211',
    'url', 'https://in211.org',
    'note', 'Free and confidential. Ask for wheelchair-accessible transportation near you.'))
 where id = 'US-IN';

create table public.wav_requests (
  id bigint generated always as identity primary key,
  rider_id uuid not null references public.profiles (id) on delete cascade,
  market_id text references public.markets (id),
  pickup_area text,
  wav_available boolean not null,
  alternatives_shown integer not null,
  created_at timestamptz not null default now()
);
create index wav_requests_created_idx on public.wav_requests (created_at);
alter table public.wav_requests enable row level security;   -- no policies: written by the RPC below

-- Called by the rider app when the rider says they need a wheelchair-accessible vehicle.
create function public.request_wheelchair_accessible(p_lat double precision, p_lng double precision,
                                                     p_pickup_area text default null) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  v_uid uuid := public._uid();
  v_market text;
  v_alts jsonb := '[]';
  v_available boolean := false;   -- no wheelchair-accessible vehicles on Crüz yet
begin
  if p_lat is null or p_lng is null or p_lat not between -90 and 90 or p_lng not between -180 and 180 then
    perform public._fail('INVALID_LOCATION');
  end if;
  v_market := public._market_id_at(st_setsrid(st_makepoint(p_lng, p_lat), 4326)::geography);
  if v_market is not null then
    -- A city market without its own list uses its state's.
    select case when jsonb_array_length(m.wav_alternatives) > 0 then m.wav_alternatives
                else coalesce((select s.wav_alternatives from public.markets s
                                where s.state_code = m.state_code and s.kind = 'STATE' limit 1), '[]') end
      into v_alts
      from public.markets m where m.id = v_market;
  end if;

  -- One row per rider per 10 minutes is enough for the records (toggling shouldn't spam them).
  if not exists (select 1 from public.wav_requests
                  where rider_id = v_uid and created_at > now() - interval '10 minutes') then
    insert into public.wav_requests (rider_id, market_id, pickup_area, wav_available, alternatives_shown)
    values (v_uid, v_market, left(p_pickup_area, 120), v_available, jsonb_array_length(v_alts));
  end if;

  return jsonb_build_object('available', v_available, 'market_id', v_market, 'alternatives', v_alts);
end $$;

revoke execute on function public.request_wheelchair_accessible(double precision, double precision, text)
  from public, anon, authenticated;
grant execute on function public.request_wheelchair_accessible(double precision, double precision, text)
  to authenticated;
