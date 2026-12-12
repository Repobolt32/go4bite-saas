// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readDashCache, writeDashCache, clearDashCache } from '@/lib/riderDashCache';

const TENANT_A = 'tenant-a';
const TENANT_B = 'tenant-b';
const cache = { rider: { id: 'r1', name: 'A', phone: '9' }, stats: { totalDeliveries: 1 } };

describe('riderDashCache', () => {
  beforeEach(() => { sessionStorage.clear(); vi.useRealTimers(); });

  it('round-trips write/read under the tenant-prefixed key', () => {
    writeDashCache(TENANT_A, cache);
    expect(readDashCache(TENANT_A)?.rider.id).toBe('r1');
    expect(sessionStorage.getItem('rider_dash_cache:t:tenant-a')).not.toBeNull();
  });

  it('never returns one tenant cache to another tenant', () => {
    writeDashCache(TENANT_A, cache);

    expect(readDashCache(TENANT_B)).toBeNull();
    expect(readDashCache(null)).toBeNull();
  });

  it('switching tenants reads only the new tenant, never stale data', () => {
    writeDashCache(TENANT_A, cache);
    writeDashCache(TENANT_B, {
      rider: { id: 'r1', name: 'A', phone: '9' },
      stats: { totalDeliveries: 99 },
    });

    expect(readDashCache(TENANT_A)?.stats).toEqual({ totalDeliveries: 1 });
    expect(readDashCache(TENANT_B)?.stats).toEqual({ totalDeliveries: 99 });

    clearDashCache(TENANT_A);
    expect(readDashCache(TENANT_A)).toBeNull();
    expect(readDashCache(TENANT_B)?.stats).toEqual({ totalDeliveries: 99 });
  });

  it('never persists or returns activeOrders (must be server-fresh)', () => {
    // Even if a caller sneaks activeOrders in, it must not survive the round-trip.
    writeDashCache(TENANT_A, {
      ...cache,
      activeOrders: [{ id: 'o1', order_status: 'out_for_delivery' }],
    } as never);
    expect(readDashCache(TENANT_A)).not.toHaveProperty('activeOrders');
    expect(sessionStorage.getItem('rider_dash_cache:t:tenant-a')).not.toContain('activeOrders');
  });

  it('expired (>5min) reads as null', () => {
    vi.useFakeTimers();
    writeDashCache(TENANT_A, cache);
    vi.advanceTimersByTime(5 * 60_000 + 1);
    expect(readDashCache(TENANT_A)).toBeNull();
  });

  it('corrupt JSON reads as null; clear without a tenant removes every tenant cache', () => {
    sessionStorage.setItem('rider_dash_cache:t:tenant-a', '{oops');
    expect(readDashCache(TENANT_A)).toBeNull();

    writeDashCache(TENANT_A, cache);
    writeDashCache(TENANT_B, cache);
    sessionStorage.setItem('rider_dash_cache', JSON.stringify({ rider: { id: 'legacy' } }));

    clearDashCache();

    expect(readDashCache(TENANT_A)).toBeNull();
    expect(readDashCache(TENANT_B)).toBeNull();
    expect(sessionStorage.getItem('rider_dash_cache')).toBeNull();
  });
});
