// Presentation helpers for the driver bid board. The server (ride_board RPC) computes the
// numbers; this only formats them so every screen shows the same transparent breakdown.

export interface BoardRow {
  request_id: string;
  pickup_area: string;
  dropoff_area: string;
  est_miles: number;
  est_minutes: number;
  bid_cents: number;
  pickup_miles: number;
  est_driver_net_cents: number;
  cents_per_mile: number | null;
  can_accept: boolean;
  miles_to_unlock: number;
}

export const dollars = (cents: number): string => `$${(cents / 100).toFixed(2)}`;

/** "$9.12 net · $1.90/mi": net of card fees, insurance and the booking fee, over pickup + trip miles. */
export function netLine(r: Pick<BoardRow, 'est_driver_net_cents' | 'cents_per_mile'>): string {
  const perMile = r.cents_per_mile == null ? '' : ` · $${r.cents_per_mile.toFixed(2)}/mi`;
  return `${dollars(r.est_driver_net_cents)} net${perMile}`;
}

/** Why Accept is locked, in the driver's words. */
export function lockReason(r: Pick<BoardRow, 'can_accept' | 'miles_to_unlock'>, online: boolean): string | null {
  if (r.can_accept) return null;
  if (!online) return 'Go online to accept';
  return `Get ${r.miles_to_unlock.toFixed(1)} mi closer to unlock`;
}

/** Rides the driver can take now first, best $/mile first. No acceptance-rate gating. */
export function sortBoard<T extends BoardRow>(rows: T[]): T[] {
  return [...rows].sort((a, b) =>
    Number(b.can_accept) - Number(a.can_accept) || (b.cents_per_mile ?? 0) - (a.cents_per_mile ?? 0));
}
