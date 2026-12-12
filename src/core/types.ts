/** Shared, framework-free domain types. Money is always integer cents. */

export type TripStatus =
  | 'ACCEPTED'
  | 'ARRIVED_AT_PICKUP'
  | 'IN_PROGRESS'
  | 'COMPLETED'
  | 'CANCELLED';

/** Indiana TNC insurance periods. */
export type TncPeriod = 1 | 2 | 3;

export interface PricingConfig {
  /** Minimum the driver must net before fees, in cents. */
  baseDriverMinCents: number;
  /** Flat platform booking fee, in cents. */
  platformFeeCents: number;
  /** Pass-through commercial insurance rate, in cents per mile (fractional allowed). */
  insuranceRateCentsPerMile: number;
}

export const DEFAULT_PRICING: PricingConfig = {
  baseDriverMinCents: 500,
  platformFeeCents: 150,
  insuranceRateCentsPerMile: 10,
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
