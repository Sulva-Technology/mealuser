import { describe, it, expect } from 'vitest';
import { mapVendor, normalizeOrder } from '../store';

describe('mapVendor pickup fields', () => {
  it('reads pickupEnabled and instructions from the catalog', () => {
    const v = mapVendor({ id: 'v1', displayName: 'Mama Put', pickupEnabled: true, pickupInstructions: 'Kitchen window' });
    expect(v.pickupEnabled).toBe(true);
    expect(v.pickupInstructions).toBe('Kitchen window');
  });

  it('treats a missing flag as no pickup', () => {
    const v = mapVendor({ id: 'v1', displayName: 'Mama Put' });
    expect(v.pickupEnabled).toBe(false);
    expect(v.pickupInstructions).toBeNull();
  });
});

describe('normalizeOrder fulfilment', () => {
  const base = { id: 'o1', orderStatus: 'paid', foodSubtotalKobo: 100000, totalKobo: 100000 };

  it('maps a pickup order with no location', () => {
    const o = normalizeOrder({ ...base, fulfillmentType: 'pickup', locationId: null, deliveryFeeKobo: 0, pickupInstructions: 'Gate B', deliveryHandoff: { code: '4821', instruction: 'Show this code to the vendor' } });
    expect(o.fulfillmentType).toBe('pickup');
    expect(o.locationId).toBe('');
    expect(o.deliveryFeeKobo).toBe(0);
    expect(o.pickupInstructions).toBe('Gate B');
    expect(o.deliveryCode).toBe('4821');
  });

  it('defaults to delivery for older payloads', () => {
    expect(normalizeOrder({ ...base, locationId: 'l1' }).fulfillmentType).toBe('delivery');
  });

  it('keeps the local pickup type when a refresh omits it', () => {
    const existing = normalizeOrder({ ...base, fulfillmentType: 'pickup', pickupInstructions: 'Gate B' });
    const refreshed = normalizeOrder({ id: 'o1', orderStatus: 'ready' }, existing);
    expect(refreshed.fulfillmentType).toBe('pickup');
    expect(refreshed.pickupInstructions).toBe('Gate B');
  });
});

import { formatPickupHours, isPickupClosedForDate, lagosNow } from '../utils/pickupHours';

describe('pickup hours', () => {
  it('maps the pickup window from the catalog', () => {
    const v = mapVendor({ id: 'v1', displayName: 'Mama Put', pickupEnabled: true, pickupOpensAt: '10:00', pickupClosesAt: '18:00' });
    expect(v.pickupOpensAt).toBe('10:00');
    expect(formatPickupHours(v)).toBe('10:00–18:00');
    expect(formatPickupHours(mapVendor({ id: 'v2', displayName: 'X' }))).toBeNull();
  });

  it('reads the Lagos clock regardless of the device timezone', () => {
    // 16:30 UTC = 17:30 in Lagos (UTC+1)
    expect(lagosNow(new Date('2026-12-05T16:30:00Z'))).toEqual({ date: '2026-12-05', time: '17:30' });
    // 23:30 UTC rolls to the next Lagos day
    expect(lagosNow(new Date('2026-12-05T23:30:00Z'))).toEqual({ date: '2026-12-06', time: '00:30' });
  });

  it('is closed only for today, at or after closing time', () => {
    const vendor = { pickupClosesAt: '18:00' };
    const evening = new Date('2026-12-05T17:00:00Z'); // 18:00 Lagos
    const afternoon = new Date('2026-12-05T15:00:00Z'); // 16:00 Lagos
    expect(isPickupClosedForDate(vendor, '2026-12-05', evening)).toBe(true);
    expect(isPickupClosedForDate(vendor, '2026-12-05', afternoon)).toBe(false);
    expect(isPickupClosedForDate(vendor, '2026-12-06', evening)).toBe(false);
    expect(isPickupClosedForDate({ pickupClosesAt: null }, '2026-12-05', evening)).toBe(false);
  });
});

describe('order pickup hours', () => {
  it('carries the pickup window onto a pickup order', () => {
    const o = normalizeOrder({ id: 'o1', orderStatus: 'ready', foodSubtotalKobo: 1, totalKobo: 1, fulfillmentType: 'pickup', locationId: null, pickupOpensAt: '10:00', pickupClosesAt: '18:00' });
    expect(o.pickupOpensAt).toBe('10:00');
    expect(formatPickupHours(o)).toBe('10:00–18:00');
  });
});
