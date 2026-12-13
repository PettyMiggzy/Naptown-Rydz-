// Presentation helpers for the driver bid board. The server (ride_board RPC) computes the
// numbers; this only formats them so every screen shows the same transparent breakdown.

import {
  insuranceFeeCents, minBidFloorCents, platformFeeCents, processingFeeCents, suggestedBidCents,
} from './pricing';
import { DEFAULT_PRICING, type PricingConfig } from './types';

export interface BoardRow {
  request_id: string;
  pickup_area: string;
  dropoff_area: string;
  est_miles: number;
  est_minutes: number;
  bid_cents: number;
  tip_cents: number;
  /** Set when the rider raised an unclaimed offer: what it started at. */
  raised_from_cents: number | null;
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

/** "Rider offers $18.00 (raised from $15.00) + $2.00 tip" */
export function offerLine(r: Pick<BoardRow, 'bid_cents' | 'tip_cents' | 'raised_from_cents'>): string {
  const raised = r.raised_from_cents != null ? ` (raised from ${dollars(r.raised_from_cents)})` : '';
  const tip = r.tip_cents > 0 ? ` + ${dollars(r.tip_cents)} tip` : '';
  return `Rider offers ${dollars(r.bid_cents)}${raised}${tip}`;
}

/** Quick-pick raises for an unclaimed offer: +$1, +$2, +$5 over the current bid. */
export const raiseOptions = (currentBidCents: number): number[] => [100, 200, 500].map((d) => currentBidCents + d);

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

// ---------------------------------------------------------------------------------------------
// Sample rides: shown (clearly labelled) when the driver isn't approved yet or the board is empty,
// so they can see how the board works. Same math as the ride_board RPC, never sent to the server.
// ---------------------------------------------------------------------------------------------

export const SAMPLE_PREFIX = 'sample-';
export const isSample = (id: string): boolean => id.startsWith(SAMPLE_PREFIX);

const SAMPLE_ACCEPT_RADIUS_MILES = 5;

// [pickup area, drop-off area, trip miles, minutes, miles to pickup, offer vs suggested, pre-tip, raised by]
const SAMPLES: [string, string, number, number, number, number, number, number][] = [
  ['Broad Ripple', 'Downtown', 7.4, 17, 1.2, 1.08, 200, 0],
  ['Fountain Square', 'Indianapolis Airport', 11.8, 19, 2.6, 1.0, 0, 200],
  ['Mass Ave', 'Carmel Arts District', 17.6, 27, 0.8, 1.12, 0, 0],
  ['Irvington', 'Lucas Oil Stadium', 6.1, 14, 3.4, 0.96, 0, 0],
  ['Bates-Hendricks', 'IU Health Methodist', 3.2, 9, 1.9, 1.15, 300, 0],
  ['Downtown', 'Noblesville', 22.4, 30, 6.8, 1.05, 0, 0],
];

export function sampleBoard(cfg: PricingConfig = DEFAULT_PRICING): BoardRow[] {
  return sortBoard(SAMPLES.map(([from, to, miles, minutes, pickup, factor, tip, raisedBy], i) => {
    const floor = Math.ceil(minBidFloorCents(miles, cfg) / 50) * 50;
    const bid = Math.max(floor, Math.round((suggestedBidCents(miles, cfg) * factor) / 50) * 50) + raisedBy;
    // Tips go 100% to the driver; the Crüz fee is set by trip miles; insurance covers the pickup leg too.
    const net = Math.max(0, bid - processingFeeCents(bid, cfg) - insuranceFeeCents(miles + pickup, cfg)
      - platformFeeCents(miles, cfg)) + tip;
    return {
      request_id: `${SAMPLE_PREFIX}${i + 1}`,
      pickup_area: from,
      dropoff_area: to,
      est_miles: miles,
      est_minutes: minutes,
      bid_cents: bid,
      tip_cents: tip,
      raised_from_cents: raisedBy ? bid - raisedBy : null,
      pickup_miles: pickup,
      est_driver_net_cents: net,
      cents_per_mile: Math.round(net / (miles + pickup)) / 100,
      can_accept: pickup <= SAMPLE_ACCEPT_RADIUS_MILES,
      miles_to_unlock: Math.round(Math.max(0, pickup - SAMPLE_ACCEPT_RADIUS_MILES) * 10) / 10,
    };
  }));
}

/** Tag pills for a card, in the order they show: New, Raised, then a tip. */
export function rideTags(r: Pick<BoardRow, 'request_id' | 'raised_from_cents' | 'tip_cents'>, isNew: boolean): string[] {
  const tags: string[] = [];
  if (isSample(r.request_id)) tags.push('Sample');
  else if (isNew) tags.push('New');
  if (r.raised_from_cents != null) tags.push('Raised');
  if (r.tip_cents > 0) tags.push(`+${dollars(r.tip_cents).replace('.00', '')} tip`);
  return tags;
}
