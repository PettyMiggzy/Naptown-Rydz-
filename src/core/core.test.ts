import {
  minBidFloorCents, netDriverPayoutCents, isBidAcceptable, insuranceFeeCents,
  canTransition, nextStatuses, periodForStatus, milesByPeriod, haversineMeters,
  DEFAULT_PRICING, type GpsPoint,
} from './index';

describe('pricing', () => {
  it('computes the floor from the spec formula', () => {
    // 10 mi * 10c = 100 + 500 + 150
    expect(minBidFloorCents(10)).toBe(750);
    expect(minBidFloorCents(0)).toBe(650);
  });
  it('rounds insurance up to the next cent', () => {
    expect(minBidFloorCents(3.31)).toBe(34 + 650);
    expect(insuranceFeeCents(0.01)).toBe(1);
  });
  it('is not thrown off by float noise', () => {
    expect(insuranceFeeCents(0.3)).toBe(3);
  });
  it('rejects bad miles', () => {
    expect(() => minBidFloorCents(-1)).toThrow(RangeError);
    expect(() => minBidFloorCents(NaN)).toThrow(RangeError);
  });
  it('validates bids', () => {
    expect(isBidAcceptable(750, 10)).toBe(true);
    expect(isBidAcceptable(749, 10)).toBe(false);
    expect(isBidAcceptable(750.5, 10)).toBe(false);
  });
  it('computes net payout and never goes negative', () => {
    expect(netDriverPayoutCents(2000, 12, DEFAULT_PRICING)).toBe(2000 - 150 - 120);
    expect(netDriverPayoutCents(100, 50)).toBe(0);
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
