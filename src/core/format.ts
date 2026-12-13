// Pure presentation helpers shared by every screen (unit-tested in core.test.ts).

/** Friendly text for the database's UPPER_SNAKE error codes. */
const ERRORS: Record<string, string> = {
  NOT_AUTHENTICATED: 'Please sign in again.',
  NOT_A_DRIVER: 'Finish driver sign-up first.',
  NOT_ELIGIBLE: 'Your driver account is not cleared yet.',
  VEHICLE_NOT_ELIGIBLE: 'That vehicle is not approved yet.',
  VEHICLE_NOT_FOUND: 'Vehicle not found.',
  NOT_ONLINE: 'Go online first.',
  ACTIVE_TRIP: 'Finish your current trip first.',
  REQUEST_ALREADY_OPEN: 'You already have an open ride request.',
  EST_MILES_TOO_LOW: 'That trip is too short to quote.',
  INVALID_ETA: 'Could not estimate the trip time.',
  INVALID_LOCATION: 'We could not read that location.',
  BID_BELOW_FLOOR: 'Your offer is below the minimum for this trip.',
  BID_TOO_HIGH: 'That offer is above the maximum allowed.',
  REQUEST_NOT_OPEN: 'This request is no longer open.',
  REQUEST_UNAVAILABLE: 'Another driver just took this ride.',
  TRIP_NOT_FOUND: 'Trip not found.',
  INVALID_TRANSITION: 'That step is not available right now.',
  TRIP_NOT_COMPLETED: 'The trip is not finished yet.',
  NOT_AT_PICKUP: 'You need to be at the pickup spot first.',
  OUTSIDE_ACCEPT_RADIUS: 'You are too far from the pickup to accept.',
  OUTSIDE_SERVICE_AREA: 'We are not in that area yet.',
  MARKET_NOT_LIVE: 'We have not launched in that state yet — join the waitlist.',
  UNKNOWN_MARKET: 'Unknown state.',
  PAYMENT_METHOD_REQUIRED: 'Add a card before requesting a ride.',
  PAYMENT_NOT_AUTHORIZED: 'Your card could not be authorized.',
  RAISE_TOO_EARLY: 'You can raise your offer after it has been open a while.',
  RAISE_TOO_SMALL: 'Raise by at least 50¢.',
  INVALID_TIP: 'That tip amount is not allowed.',
  TIP_ALREADY_SENT: 'You already tipped this driver.',
  TIP_WINDOW_CLOSED: 'The tip window for this ride has closed.',
  NO_SHOW_TOO_EARLY: 'Keep waiting a little longer before reporting a no-show.',
  LOCATION_STALE: 'We could not get your location. Check GPS and try again.',
  INVALID_ROLE: 'That role is not available.',
  WRONG_PIN: 'That PIN is not right.',
  PIN_INVALID: 'That PIN is not right.',
  PIN_LOCKED: 'Too many wrong PINs. Ask the rider to cancel or contact support.',
  NOT_ENOUGH_POINTS: 'You do not have enough Crüz Points for that.',
  INVALID_CREDIT: 'Points are used in steps of 500 ($5).',
  CREDIT_EXCEEDS_FARE: 'That credit is more than this ride costs.',
};

export function errorMessage(e: unknown): string {
  const raw = e && typeof e === 'object' && 'message' in e ? String((e as { message: unknown }).message) : String(e ?? '');
  const code = raw.split(':')[0].trim();
  return ERRORS[code] ?? (/^[A-Z_]+$/.test(code) ? 'Something went wrong. Try again.' : raw || 'Something went wrong.');
}

/** What each driver-gate blocker means, as an onboarding to-do. */
export const BLOCKERS: Record<string, { title: string; hint: string }> = {
  DRIVER_PENDING: { title: 'Account in review', hint: 'We are reviewing your sign-up.' },
  DRIVER_SUSPENDED: { title: 'Account suspended', hint: 'Contact support for next steps.' },
  LICENSE_NOT_VERIFIED: { title: "Driver's license", hint: 'Upload a clear photo of your license.' },
  LICENSE_EXPIRED: { title: "Driver's license expired", hint: 'Upload your renewed license.' },
  PERSONAL_INSURANCE_NOT_VERIFIED: { title: 'Personal auto insurance', hint: 'Upload your insurance card.' },
  PERSONAL_INSURANCE_EXPIRED: { title: 'Insurance expired', hint: 'Upload your current insurance card.' },
  IDENTITY_NOT_VERIFIED: { title: 'Identity check', hint: 'Upload a profile photo.' },
  BACKGROUND_CHECK_NOT_CLEAR: { title: 'Background check', hint: 'Pay the screening fee and finish the Checkr form.' },
  DRUG_POLICY_NOT_ACKNOWLEDGED: { title: 'Zero-tolerance policy', hint: 'Read and accept the safety policy.' },
  PAYOUTS_NOT_ENABLED: { title: 'Payouts', hint: 'Connect your bank with Stripe.' },
  NO_ELIGIBLE_VEHICLE: { title: 'Vehicle', hint: 'Add your car and its registration.' },
  MARKET_NOT_LIVE: { title: 'Your state is on the waitlist', hint: 'We will tell you the day we launch there.' },
  SUBSCRIPTION_REQUIRED: { title: 'Membership', hint: 'An active membership is required.' },
};

export const dollars = (cents: number): string => `${cents < 0 ? '-' : ''}$${(Math.abs(cents) / 100).toFixed(2)}`;

export function duration(minutes: number): string {
  const m = Math.max(0, Math.round(minutes));
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} hr ${m % 60} min`;
}

export const miles = (m: number): string => `${m.toFixed(m < 10 ? 1 : 0)} mi`;

/** mm:ss until an ISO timestamp (never negative). */
export function countdown(untilIso: string, now = Date.now()): string {
  const s = Math.max(0, Math.floor((new Date(untilIso).getTime() - now) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export const TRIP_STATUS_LABEL: Record<string, string> = {
  ACCEPTED: 'Driver on the way',
  ARRIVED_AT_PICKUP: 'Driver has arrived',
  IN_PROGRESS: 'On your trip',
  COMPLETED: 'Trip complete',
  CANCELLED: 'Trip cancelled',
};

/** Round to the nearest allowed offer step (25¢) and clamp into [floor, max]. */
export function snapOffer(cents: number, floor: number, max: number): number {
  const snapped = Math.round(cents / 25) * 25;
  return Math.min(max, Math.max(floor, snapped));
}

/** Slider steps between the floor and 2x suggested, in 25¢ increments (capped for sanity). */
export function offerSteps(floor: number, suggested: number, max = 50000): number[] {
  const top = Math.min(max, Math.max(suggested * 2, floor + 500));
  const out: number[] = [];
  for (let c = Math.ceil(floor / 25) * 25; c <= top && out.length < 400; c += 25) out.push(c);
  return out;
}

/** Decode a Google encoded polyline (precision 5) into lat/lng pairs. */
export function decodePolyline(str: string): { latitude: number; longitude: number }[] {
  const out: { latitude: number; longitude: number }[] = [];
  let i = 0, lat = 0, lng = 0;
  while (i < str.length) {
    for (const axis of [0, 1]) {
      let shift = 0, result = 0, b: number;
      do {
        b = str.charCodeAt(i++) - 63;
        result |= (b & 0x1f) << shift;
        shift += 5;
      } while (b >= 0x20);
      const d = result & 1 ? ~(result >> 1) : result >> 1;
      if (axis === 0) lat += d; else lng += d;
    }
    out.push({ latitude: lat / 1e5, longitude: lng / 1e5 });
  }
  return out;
}
