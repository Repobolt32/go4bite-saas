// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readDashCache, writeDashCache, clearDashCache } from '@/lib/riderDashCache';

const cache = { rider: { id: 'r1', name: 'A', phone: '9' }, stats: { totalDeliveries: 1 } };

describe('riderDashCache', () => {
  beforeEach(() => { sessionStorage.clear(); vi.useRealTimers(); });

  it('round-trips write/read', () => {
    writeDashCache(cache);
    expect(readDashCache()?.rider.id).toBe('r1');
  });

  it('never persists or returns activeOrders (must be server-fresh)', () => {
    // Even if a caller sneaks activeOrders in, it must not survive the round-trip.
    writeDashCache({ ...cache, activeOrders: [{ id: 'o1', order_status: 'out_for_delivery' }] } as never);
    expect(readDashCache()).not.toHaveProperty('activeOrders');
    expect(sessionStorage.getItem('rider_dash_cache')).not.toContain('activeOrders');
  });

  it('expired (>5min) reads as null', () => {
    vi.useFakeTimers();
    writeDashCache(cache);
    vi.advanceTimersByTime(5 * 60_000 + 1);
    expect(readDashCache()).toBeNull();
  });

  it('corrupt JSON reads as null; clear removes', () => {
    sessionStorage.setItem('rider_dash_cache', '{oops');
    expect(readDashCache()).toBeNull();
    writeDashCache(cache);
    clearDashCache();
    expect(readDashCache()).toBeNull();
  });
});
