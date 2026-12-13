import { DEFAULT_PRICING, type PricingConfig } from './types';

/*
 * Driver-first pricing. Mirrors the SQL pricing functions in supabase/migrations (the database
 * is authoritative; this lets the UI show the same numbers). All math is integer cents.
 *
 *   driver floor pay = max(driverMin, ceil(miles x driverMinPerMile))
 *   Crüz fee         = min(cap $3, 75c + 25c x miles)
 *   floor bid        = grossUp(driver floor pay + insurance(miles) + Crüz fee)
 *   suggested bid    = grossUp(max(floor pay + bump, ceil(miles x suggestedPerMile)) + insurance + Crüz fee)
 *   grossUp(x)       = smallest total T with T - processingFee(T) >= x
 */

function assertMiles(miles: number): void {
  if (!Number.isFinite(miles) || miles < 0) throw new RangeError('miles must be a non-negative finite number');
}

export function insuranceFeeCents(miles: number, cfg: PricingConfig = DEFAULT_PRICING): number {
  return Math.ceil(Math.max(0, miles) * cfg.insuranceRateCentsPerMile - 1e-9);
}

/** Card processing fee on a charged total (e.g. 2.9% + 30c), rounded half up. */
export function processingFeeCents(totalCents: number, cfg: PricingConfig = DEFAULT_PRICING): number {
  return Math.round((totalCents * cfg.processingFeeBps) / 10000) + cfg.processingFeeFixedCents;
}

/**
 * Smallest total whose remainder after processing covers `netCents`.
 * total - fee(total) never decreases as total grows (the fee rises at most 1c per 1c), so
 * stepping up from just below the analytic estimate finds the exact minimum.
 */
export function grossUpCents(netCents: number, cfg: PricingConfig = DEFAULT_PRICING): number {
  const estimate = Math.floor(((netCents + cfg.processingFeeFixedCents) * 10000) / (10000 - cfg.processingFeeBps));
  let total = Math.max(netCents, estimate - 2);
  while (total - processingFeeCents(total, cfg) < netCents) total += 1;
  return total;
}

/** The Crüz fee for a ride of `miles` (estimated): 75c + 25c/mi, never more than the cap. */
export function platformFeeCents(miles: number, cfg: PricingConfig = DEFAULT_PRICING): number {
  return Math.min(cfg.platformProfitCents, cfg.platformFeeBaseCents + Math.ceil(Math.max(0, miles) * cfg.platformFeePerMileCents - 1e-9));
}

export function driverFloorPayCents(miles: number, cfg: PricingConfig = DEFAULT_PRICING): number {
  assertMiles(miles);
  return Math.max(cfg.driverMinCents, Math.ceil(miles * cfg.driverMinPerMileCents - 1e-9));
}

export function minBidFloorCents(miles: number, cfg: PricingConfig = DEFAULT_PRICING): number {
  return grossUpCents(driverFloorPayCents(miles, cfg) + insuranceFeeCents(miles, cfg) + platformFeeCents(miles, cfg), cfg);
}

export function suggestedBidCents(miles: number, cfg: PricingConfig = DEFAULT_PRICING): number {
  const pay = Math.max(
    driverFloorPayCents(miles, cfg) + cfg.suggestedMinBumpCents,
    Math.ceil(miles * cfg.driverSuggestedPerMileCents - 1e-9),
  );
  return grossUpCents(pay + insuranceFeeCents(miles, cfg) + platformFeeCents(miles, cfg), cfg);
}

export interface FareBreakdown {
  fareCents: number;
  processingFeeCents: number;
  insuranceFeeCents: number;
  platformProfitCents: number;
  driverNetCents: number;
}

/**
 * Where a rider's fare goes. `billableMiles` should include the pickup leg (Period 2) when
 * known; the final insurance charge uses actual GPS miles at trip close.
 */
export function fareBreakdown(fareCents: number, billableMiles: number, cfg: PricingConfig = DEFAULT_PRICING): FareBreakdown {
  const processing = processingFeeCents(fareCents, cfg);
  const insurance = insuranceFeeCents(billableMiles, cfg);
  const fee = platformFeeCents(billableMiles, cfg);
  return {
    fareCents,
    processingFeeCents: processing,
    insuranceFeeCents: insurance,
    platformProfitCents: fee,
    driverNetCents: Math.max(0, fareCents - processing - insurance - fee),
  };
}

export function isBidAcceptable(bidCents: number, miles: number, cfg: PricingConfig = DEFAULT_PRICING): boolean {
  return Number.isInteger(bidCents) && bidCents >= minBidFloorCents(miles, cfg);
}
