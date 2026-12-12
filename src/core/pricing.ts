import { DEFAULT_PRICING, type PricingConfig } from './types';

/**
 * Mirrors public.min_bid_floor_cents() in supabase/migrations. The database is
 * authoritative; this exists so the UI can show the floor and so the logic is testable.
 *
 * floor = ceil(miles * insuranceRate) + baseDriverMin + platformFee
 */
export function minBidFloorCents(
  estimatedMiles: number,
  cfg: PricingConfig = DEFAULT_PRICING,
): number {
  if (!Number.isFinite(estimatedMiles) || estimatedMiles < 0) {
    throw new RangeError('estimatedMiles must be a non-negative finite number');
  }
  return (
    Math.ceil(estimatedMiles * cfg.insuranceRateCentsPerMile - 1e-9) +
    cfg.baseDriverMinCents +
    cfg.platformFeeCents
  );
}

export function insuranceFeeCents(miles: number, cfg: PricingConfig = DEFAULT_PRICING): number {
  return Math.ceil(Math.max(0, miles) * cfg.insuranceRateCentsPerMile - 1e-9);
}

/** Estimated driver net shown on the bid board: fare minus platform fee minus insurance on all billable miles. */
export function netDriverPayoutCents(
  bidCents: number,
  billableMiles: number,
  cfg: PricingConfig = DEFAULT_PRICING,
): number {
  return Math.max(0, bidCents - cfg.platformFeeCents - insuranceFeeCents(billableMiles, cfg));
}

export function isBidAcceptable(
  bidCents: number,
  estimatedMiles: number,
  cfg: PricingConfig = DEFAULT_PRICING,
): boolean {
  return Number.isInteger(bidCents) && bidCents >= minBidFloorCents(estimatedMiles, cfg);
}
