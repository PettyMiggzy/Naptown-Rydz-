import {
  minBidFloorCents, suggestedBidCents, fareBreakdown, isBidAcceptable, insuranceFeeCents, platformFeeCents,
  processingFeeCents, grossUpCents, driverFloorPayCents,
  canTransition, nextStatuses, periodForStatus, milesByPeriod, haversineMeters,
  DEFAULT_PRICING, type GpsPoint,
} from './index';

describe('pricing (driver-first)', () => {
  it('uses the per-ride minimum on short trips and per-mile on long ones', () => {
    expect(driverFloorPayCents(2)).toBe(450);
    expect(driverFloorPayCents(10)).toBe(1150);
  });
  it('charges processing on the total, half up', () => {
    expect(processingFeeCents(1500)).toBe(44 + 30); // 43.5 -> 44
    expect(processingFeeCents(1000)).toBe(29 + 30);
  });
  it('gross-up always leaves at least the net after processing, and is minimal', () => {
    for (let net = 0; net < 20000; net += 7) {
      const t = grossUpCents(net);
      expect(t - processingFeeCents(t)).toBeGreaterThanOrEqual(net);
      expect(t - 1 - processingFeeCents(t - 1)).toBeLessThan(net);
    }
  });
  it('floor protects driver minimum, insurance and the Crüz fee', () => {
    // 2.5 mi: pay 450 + insurance 70 + fee (75 + 63) 138 = 658 -> grossed up to 709 (709 - 51 card = 658)
    expect(minBidFloorCents(2.5)).toBe(709);
    const b = fareBreakdown(709, 2.5);
    expect(b.driverNetCents).toBe(450);
    expect(b.platformProfitCents).toBe(138);
  });
  it('scales the Crüz fee with distance and caps it at $3', () => {
    expect(platformFeeCents(0)).toBe(75);
    expect(platformFeeCents(2)).toBe(125);
    expect(platformFeeCents(5)).toBe(200);
    expect(platformFeeCents(9)).toBe(300);
    expect(platformFeeCents(40)).toBe(300);
    // Always covers the 50 points (50c) a ride earns.
    for (const mi of [0, 0.5, 3, 12]) expect(platformFeeCents(mi)).toBeGreaterThanOrEqual(50);
  });
  it('keeps the driver floor at $1.15/mi and suggests $1.25/mi', () => {
    expect(driverFloorPayCents(16)).toBe(1840);
    expect(suggestedBidCents(16)).toBe(2861);
    expect(minBidFloorCents(6.4)).toBe(1216);
  });
  it('suggested bid sits above the floor', () => {
    for (const mi of [0.5, 2, 7, 14, 30]) expect(suggestedBidCents(mi)).toBeGreaterThan(minBidFloorCents(mi));
  });
  it('fare breakdown adds back up to the fare', () => {
    const b = fareBreakdown(2800, 14);
    expect(b.processingFeeCents + b.insuranceFeeCents + b.platformProfitCents + b.driverNetCents).toBe(2800);
  });
  it('never shows a negative driver net', () => {
    expect(fareBreakdown(300, 20).driverNetCents).toBe(0);
  });
  it('rounds insurance up to the next cent without float noise', () => {
    expect(insuranceFeeCents(0.01)).toBe(1);
    expect(insuranceFeeCents(2.5)).toBe(70);
  });
  it('rejects bad miles and non-integer bids', () => {
    expect(() => minBidFloorCents(-1)).toThrow(RangeError);
    expect(() => minBidFloorCents(NaN)).toThrow(RangeError);
    expect(isBidAcceptable(709, 2.5)).toBe(true);
    expect(isBidAcceptable(708, 2.5)).toBe(false);
    expect(isBidAcceptable(800.5, 2.5)).toBe(false);
  });
  it('respects a custom config', () => {
    expect(minBidFloorCents(0, { ...DEFAULT_PRICING, processingFeeBps: 0, processingFeeFixedCents: 0 })).toBe(450 + 75);
  });
});

describe('trip machine', () => {
  it('allows the happy path for the driver', () => {
    expect(canTransition('ACCEPTED', 'ARRIVED_AT_PICKUP', 'DRIVER')).toBe(true);
    expect(canTransition('ARRIVED_AT_PICKUP', 'IN_PROGRESS', 'DRIVER')).toBe(true);
    expect(canTransition('IN_PROGRESS', 'COMPLETED', 'DRIVER')).toBe(true);
  });
  it('blocks riders from advancing and skipping', () => {
    expect(canTransition('ACCEPTED', 'ARRIVED_AT_PICKUP', 'RIDER')).toBe(false);
    expect(canTransition('ACCEPTED', 'IN_PROGRESS', 'DRIVER')).toBe(false);
    expect(canTransition('IN_PROGRESS', 'CANCELLED', 'RIDER')).toBe(false);
  });
  it('terminal states are dead ends', () => {
    expect(nextStatuses('COMPLETED', 'DRIVER')).toEqual([]);
    expect(nextStatuses('CANCELLED', 'RIDER')).toEqual([]);
  });
  it('maps statuses to insurance periods', () => {
    expect(periodForStatus('ACCEPTED')).toBe(2);
    expect(periodForStatus('ARRIVED_AT_PICKUP')).toBe(2);
    expect(periodForStatus('IN_PROGRESS')).toBe(3);
    expect(periodForStatus('COMPLETED')).toBeNull();
  });
});

describe('mileage', () => {
  // ~0.01 deg lat ≈ 1.1 km ≈ 0.69 mi, driven at ~15 m/s
  const p = (lat: number, sec: number, period: 1 | 2 | 3, accuracyM = 5): GpsPoint =>
    ({ lat, lng: -86.158, accuracyM, recordedAt: 1_700_000_000_000 + sec * 1000, period });

  it('attributes distance to the earlier point\'s period', () => {
    const m = milesByPeriod([p(39.76, 0, 1), p(39.77, 75, 2), p(39.78, 150, 3), p(39.79, 225, 3)]);
    const mi = haversineMeters({ lat: 39.76, lng: -86.158 }, { lat: 39.77, lng: -86.158 }) / 1609.344;
    expect(m[1]).toBeCloseTo(mi, 3);
    expect(m[2]).toBeCloseTo(mi, 3);
    expect(m[3]).toBeCloseTo(mi, 3);
  });
  it('is order independent', () => {
    const pts = [p(39.76, 0, 2), p(39.77, 75, 2)];
    expect(milesByPeriod([...pts].reverse())[2]).toBeCloseTo(milesByPeriod(pts)[2], 6);
  });
  it('ignores inaccurate fixes and GPS teleports', () => {
    const m = milesByPeriod([p(39.76, 0, 2), p(39.77, 75, 2, 200), p(45.0, 80, 2), p(39.77, 150, 2)]);
    const mi = haversineMeters({ lat: 39.76, lng: -86.158 }, { lat: 39.77, lng: -86.158 }) / 1609.344;
    expect(m[2]).toBeCloseTo(mi, 3);
  });
  it('returns zeros for fewer than two points', () => {
    expect(milesByPeriod([p(39.76, 0, 1)])).toEqual({ 1: 0, 2: 0, 3: 0 });
  });
});

import { netLine, lockReason, sortBoard, dollars, offerLine, raiseOptions, sampleBoard, rideTags, isSample, type BoardRow } from './board';
import { platformFeeCents as feeFor, processingFeeCents as procFor, insuranceFeeCents as insFor } from './pricing';

describe('bid board formatting', () => {
  const row = (o: Partial<BoardRow>): BoardRow => ({
    request_id: 'r', pickup_area: 'A', dropoff_area: 'B', est_miles: 2.5, est_minutes: 12, bid_cents: 1500,
    tip_cents: 0, raised_from_cents: null, pickup_miles: 1, est_driver_net_cents: 912, cents_per_mile: 1.9, can_accept: true, miles_to_unlock: 0, ...o,
  });
  it('shows net pay and $/mile', () => {
    expect(netLine(row({}))).toBe('$9.12 net · $1.90/mi');
    expect(dollars(5)).toBe('$0.05');
  });
  it('shows raised offers and pre-tips', () => {
    expect(offerLine(row({}))).toBe('Rider offers $15.00');
    expect(offerLine(row({ bid_cents: 1800, raised_from_cents: 1500, tip_cents: 200 })))
      .toBe('Rider offers $18.00 (raised from $15.00) + $2.00 tip');
    expect(raiseOptions(1500)).toEqual([1600, 1700, 2000]);
  });
  it('explains locked rides', () => {
    expect(lockReason(row({}), true)).toBeNull();
    expect(lockReason(row({ can_accept: false, miles_to_unlock: 12.34 }), true)).toBe('Get 12.3 mi closer to unlock');
    expect(lockReason(row({ can_accept: false }), false)).toBe('Go online to accept');
  });
  it('builds sample rides with the same math as the server', () => {
    const rows = sampleBoard();
    expect(rows.length).toBe(6);
    for (const r of rows) {
      expect(isSample(r.request_id)).toBe(true);
      const net = r.bid_cents - procFor(r.bid_cents) - insFor(r.est_miles + r.pickup_miles) - feeFor(r.est_miles) + r.tip_cents;
      expect(r.est_driver_net_cents).toBe(net);
      expect(r.can_accept).toBe(r.pickup_miles <= 5);
    }
    expect(rows[rows.length - 1].can_accept).toBe(false); // locked rides sort last
    expect(rows.some((r) => r.raised_from_cents != null)).toBe(true);
  });
  it('tags cards', () => {
    expect(rideTags(row({ tip_cents: 200 }), true)).toEqual(['New', '+$2 tip']);
    expect(rideTags(row({ raised_from_cents: 1300 }), false)).toEqual(['Raised']);
    expect(rideTags(row({ request_id: 'sample-1', tip_cents: 250 }), true)).toEqual(['Sample', '+$2.50 tip']);
  });
  it('lists takeable rides first, best $/mile first', () => {
    const rows = [row({ request_id: 'far', can_accept: false, cents_per_mile: 3 }),
                  row({ request_id: 'ok', cents_per_mile: 1.2 }), row({ request_id: 'best', cents_per_mile: 2 })];
    expect(sortBoard(rows).map((r) => r.request_id)).toEqual(['best', 'ok', 'far']);
  });
});

import { errorMessage, countdown, duration, snapOffer, offerSteps, decodePolyline, BLOCKERS } from './format';

describe('format helpers', () => {
  it('maps database error codes to friendly text', () => {
    expect(errorMessage({ message: 'BID_BELOW_FLOOR: floor 875' })).toMatch(/below the minimum/);
    expect(errorMessage(new Error('SOME_NEW_CODE'))).toBe('Something went wrong. Try again.');
    expect(errorMessage({ message: 'Network request failed' })).toBe('Network request failed');
  });
  it('formats time', () => {
    expect(duration(75)).toBe('1 hr 15 min');
    expect(countdown('2026-01-01T00:01:05Z', Date.parse('2026-01-01T00:00:00Z'))).toBe('1:05');
    expect(countdown('2026-01-01T00:00:00Z', Date.parse('2026-01-01T00:05:00Z'))).toBe('0:00');
  });
  it('snaps and steps offers', () => {
    expect(snapOffer(1013, 875, 50000)).toBe(1025);
    expect(snapOffer(100, 875, 50000)).toBe(875);
    const s = offerSteps(875, 1400);
    expect(s[0]).toBe(875);
    expect(s[s.length - 1]).toBe(2800);
  });
  it('decodes the reference polyline', () => {
    const pts = decodePolyline('_p~iF~ps|U_ulLnnqC_mqNvxq`@');
    expect(pts[0]).toEqual({ latitude: 38.5, longitude: -120.2 });
    expect(pts[2].latitude).toBeCloseTo(43.252, 3);
  });
  it('explains every blocker the gate can return', () => {
    expect(BLOCKERS.PAYOUTS_NOT_ENABLED.title).toBe('Payouts');
  });
});

import { creditOptions, cardChargeCents, pointsToNextReward, dollars as money } from './index';

describe('Crüz Points', () => {
  it('offers credit in steps the balance and fare can cover', () => {
    expect(creditOptions(1200, 1500, 0, 500)).toEqual([0, 500, 1000]);
    expect(creditOptions(400, 1500, 0, 500)).toEqual([0]);
    // The card must still be charged 50¢: a $10.40 fare can take at most $5.
    expect(creditOptions(5000, 1040, 0, 500)).toEqual([0, 500]);
    // A pre-tip counts toward what credit can cover.
    expect(creditOptions(5000, 1000, 100, 500)).toEqual([0, 500, 1000]);
  });
  it('keeps the list short but always includes the largest credit', () => {
    expect(creditOptions(10000, 9000, 0, 500)).toEqual([0, 500, 1000, 1500, 8500]);
  });
  it('works out the card charge and the next reward', () => {
    expect(cardChargeCents(1500, 200, 1000)).toBe(700);
    expect(pointsToNextReward(350, 500)).toBe(150);
    expect(pointsToNextReward(650, 500)).toBe(0);
  });
  it('formats negative amounts for receipt credits', () => {
    expect(money(-500)).toBe('-$5.00');
    expect(money(1234)).toBe('$12.34');
  });
});

describe('navigation hand-off', () => {
  const { navUrls, navAppsFor } = require('./index') as typeof import('./index');
  const pin = { lat: 39.7684, lng: -86.1581, address: '1 Monument Cir, Indianapolis, IN' };

  test('Apple Maps is offered on iOS only', () => {
    expect(navAppsFor('ios')).toEqual(['google', 'waze', 'apple']);
    expect(navAppsFor('android')).toEqual(['google', 'waze']);
  });

  test('routes to the exact pin, app scheme first then https', () => {
    expect(navUrls('google', 'android', pin)).toEqual([
      'google.navigation:q=39.7684,-86.1581&mode=d',
      'https://www.google.com/maps/dir/?api=1&destination=39.7684,-86.1581&travelmode=driving&dir_action=navigate',
    ]);
    expect(navUrls('google', 'ios', pin)[0]).toBe('comgooglemaps://?daddr=39.7684,-86.1581&directionsmode=driving');
    expect(navUrls('waze', 'ios', pin)).toEqual(['https://waze.com/ul?ll=39.7684,-86.1581&navigate=yes']);
    expect(navUrls('apple', 'ios', pin)).toEqual([
      'maps://?daddr=39.7684,-86.1581&dirflg=d',
      'https://maps.apple.com/?daddr=39.7684,-86.1581&dirflg=d',
    ]);
  });

  test('falls back to the encoded address when the pin is missing', () => {
    const noPin = { lat: null, lng: null, address: pin.address };
    expect(navUrls('waze', 'android', noPin)[0]).toBe(`https://waze.com/ul?q=${encodeURIComponent(pin.address)}&navigate=yes`);
    expect(navUrls('google', 'ios', noPin)[1]).toContain(`destination=${encodeURIComponent(pin.address)}`);
  });
});
