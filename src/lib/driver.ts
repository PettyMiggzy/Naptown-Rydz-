import { supabase } from './supabase';
import { requestDriverLocationPermissions, startDriverTracking, stopDriverTracking } from './locationTask';

type Result = { ok: true } | { ok: false; reason: string };

/** Go online: permissions -> server session (Period 1 starts) -> background GPS. */
export async function goOnline(vehicleId: string): Promise<Result> {
  if (!(await requestDriverLocationPermissions())) return { ok: false, reason: 'LOCATION_PERMISSION_DENIED' };
  const { error } = await supabase.rpc('go_online', { p_vehicle_id: vehicleId });
  if (error) return { ok: false, reason: error.details ? `${error.message}: ${error.details}` : error.message };
  await startDriverTracking();
  return { ok: true };
}

export async function goOffline(): Promise<Result> {
  const { error } = await supabase.rpc('go_offline');
  if (error) return { ok: false, reason: error.message }; // e.g. ACTIVE_TRIP
  await stopDriverTracking();
  return { ok: true };
}
