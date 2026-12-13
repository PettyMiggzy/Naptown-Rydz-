/** Shared, framework-free domain types. Money is always integer cents. */

export type TripStatus =
  | 'ACCEPTED'
  | 'ARRIVED_AT_PICKUP'
  | 'IN_PROGRESS'
  | 'COMPLETED'
  | 'CANCELLED';

/** Indiana TNC insurance periods. */
export type TncPeriod = 1 | 2 | 3;

/** Mirrors the pricing columns of public.platform_config. */
export interface PricingConfig {
  /** Most Crüz takes on one ride: the fee is min(this, base + per mile x est. miles). */
  platformProfitCents: number;
  platformFeeBaseCents: number;
  platformFeePerMileCents: number;
  driverMinCents: number;
  driverMinPerMileCents: number;
  driverSuggestedPerMileCents: number;
  suggestedMinBumpCents: number;
  /** Pass-through TNC insurance, cents per mile (fractional allowed). */
  insuranceRateCentsPerMile: number;
  /** Card processing estimate: basis points (290 = 2.9%) plus fixed cents. */
  processingFeeBps: number;
  processingFeeFixedCents: number;
}

export const DEFAULT_PRICING: PricingConfig = {
  platformProfitCents: 300,
  platformFeeBaseCents: 75,
  platformFeePerMileCents: 25,
  driverMinCents: 450,
  driverMinPerMileCents: 115,
  driverSuggestedPerMileCents: 125,
  suggestedMinBumpCents: 100,
  insuranceRateCentsPerMile: 28,
  processingFeeBps: 290,
  processingFeeFixedCents: 30,
};

export interface GpsPoint {
  lat: number;
  lng: number;
  /** Horizontal accuracy in meters. */
  accuracyM?: number | null;
  /** ISO timestamp or epoch ms. */
  recordedAt: string | number;
  period: TncPeriod;
}
