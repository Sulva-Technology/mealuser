import type { Vendor } from '../types';

/** "10:00–18:00", or null when the vendor has not set pickup hours. */
export function formatPickupHours(vendor?: { pickupOpensAt?: string | null; pickupClosesAt?: string | null } | null): string | null {
  return vendor?.pickupOpensAt && vendor?.pickupClosesAt ? `${vendor.pickupOpensAt}–${vendor.pickupClosesAt}` : null;
}

/** Current Africa/Lagos date (YYYY-MM-DD) and time (HH:MM), independent of the device timezone. */
export function lagosNow(now: Date = new Date()): { date: string; time: string } {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Lagos', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(now);
  const get = (t: string) => parts.find(p => p.type === t)?.value ?? '';
  return { date: `${get('year')}-${get('month')}-${get('day')}`, time: `${get('hour')}:${get('minute')}` };
}

/** True when the order is for today and the vendor's pickup window has already closed. */
export function isPickupClosedForDate(
  vendor: Pick<Vendor, 'pickupClosesAt'> | null | undefined,
  serviceDate: string,
  now: Date = new Date(),
): boolean {
  if (!vendor?.pickupClosesAt) return false;
  const local = lagosNow(now);
  return serviceDate === local.date && local.time >= vendor.pickupClosesAt;
}
