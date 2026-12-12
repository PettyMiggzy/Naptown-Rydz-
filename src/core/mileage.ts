import type { GpsPoint, TncPeriod } from './types';

const EARTH_RADIUS_M = 6371008.8;
const METERS_PER_MILE = 1609.344;

/** Drop fixes worse than this. Mirrors compute_period_miles() in SQL. */
export const MAX_ACCURACY_M = 50;
/** Drop segments implying more than this speed (GPS teleports). ~120 mph. */
export const MAX_SPEED_MPS = 53.6;

export function haversineMeters(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * Miles driven per insurance period from an ordered-or-unordered breadcrumb list.
 * Each segment is attributed to the period of its *earlier* point, i.e. the period in
 * force when the vehicle left that point. Low-accuracy fixes and impossible jumps are ignored.
 */
export function milesByPeriod(points: GpsPoint[]): Record<TncPeriod, number> {
  const out: Record<TncPeriod, number> = { 1: 0, 2: 0, 3: 0 };
  const pts = points
    .filter((p) => (p.accuracyM ?? 0) <= MAX_ACCURACY_M)
    .map((p) => ({ ...p, t: new Date(p.recordedAt).getTime() }))
    .sort((a, b) => a.t - b.t);

  // A rejected (teleport) point is skipped rather than becoming the next anchor, so one
  // bad fix cannot also discard the real segment that follows it.
  let prev = pts[0];
  for (let i = 1; i < pts.length; i++) {
    const cur = pts[i];
    const dt = (cur.t - prev.t) / 1000;
    if (dt <= 0) continue;
    const meters = haversineMeters(prev, cur);
    if (meters / dt > MAX_SPEED_MPS) continue;
    out[prev.period] += meters / METERS_PER_MILE;
    prev = cur;
  }
  return out;
}
