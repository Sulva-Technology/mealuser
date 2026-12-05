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
