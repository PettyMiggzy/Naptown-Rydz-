// Crüz Points: the rider-side math (mirrors apply_ride_credit in the database).
// 1 point = 1 cent. Credit is spent in whole steps (default 500 points = $5), and the card
// must still be charged at least MIN_CARD_CHARGE_CENTS.

export const MIN_CARD_CHARGE_CENTS = 50;

/**
 * Credit amounts the rider can choose for an open request, smallest first, always starting at 0.
 * `available` is the spendable balance plus whatever is already held on this request.
 */
export function creditOptions(available: number, fareCents: number, tipCents: number, step: number, max = 4): number[] {
  if (step <= 0) return [0];
  const cap = Math.min(available, fareCents + tipCents - MIN_CARD_CHARGE_CENTS);
  const top = Math.floor(Math.max(0, cap) / step);
  const all = Array.from({ length: top }, (_, i) => (i + 1) * step);
  // Keep the list short: the smallest steps plus the largest possible credit.
  const picked = all.length > max ? [...all.slice(0, max - 1), all[all.length - 1]] : all;
  return [0, ...picked];
}

/** What the card is charged at drop-off once credit is applied. */
export const cardChargeCents = (fareCents: number, tipCents: number, creditCents: number): number =>
  fareCents + tipCents - creditCents;

/** Points still needed to reach the next redeemable step (0 when one is already reachable). */
export const pointsToNextReward = (balance: number, step: number): number =>
  balance >= step ? 0 : step - balance;
