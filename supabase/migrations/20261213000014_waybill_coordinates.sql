-- Waybill gains the exact pickup and drop-off pins so the driver's navigation app routes to the
-- rider's pin rather than a geocoded street address (wrong entrance, wrong side of a building).
-- Same access rule as before: only the trip's rider and driver can read it.

create or replace function public.get_waybill(p_trip_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_uid uuid := public._uid(); v jsonb;
begin
  select jsonb_build_object(
    'trip_id', t.id, 'status', t.status, 'accepted_at', t.accepted_at, 'picked_up_at', t.picked_up_at,
    'fare_cents', t.fare_cents,
    'pickup_address', r.pickup_address, 'dropoff_address', r.dropoff_address,
    'pickup_lat', extensions.st_y(r.pickup::extensions.geometry),
    'pickup_lng', extensions.st_x(r.pickup::extensions.geometry),
    'dropoff_lat', extensions.st_y(r.dropoff::extensions.geometry),
    'dropoff_lng', extensions.st_x(r.dropoff::extensions.geometry),
    'driver', jsonb_build_object('first_name', dp_p.first_name, 'photo_url', d.photo_url, 'rating', d.rating_avg),
    'vehicle', jsonb_build_object('make', v.make, 'model', v.model, 'year', v.year, 'color', v.color,
                                  'plate', v.plate, 'plate_state', v.plate_state),
    -- Riders are told up front when the car records, and whether audio is included.
    'dashcam', case when v.dashcam_registered_at is not null
                    then jsonb_build_object('model', v.dashcam_model, 'records_audio', v.dashcam_records_audio) end,
    'rider', jsonb_build_object('first_name', rp.first_name, 'rating', rp.rider_rating_avg)
  ) into v
  from public.trips t
  join public.ride_requests r on r.id = t.request_id
  join public.driver_profiles d on d.user_id = t.driver_id
  join public.profiles dp_p on dp_p.id = t.driver_id
  join public.profiles rp on rp.id = t.rider_id
  join public.vehicles v on v.id = t.vehicle_id
  where t.id = p_trip_id and v_uid in (t.rider_id, t.driver_id);
  if v is null then perform public._fail('TRIP_NOT_FOUND'); end if;
  return v;
end $$;
