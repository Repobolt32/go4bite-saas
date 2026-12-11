import { describe, it, expect, vi, beforeEach } from 'vitest';

const { cacheCalls, dbQueryMock } = vi.hoisted(() => ({
  cacheCalls: [] as { keyParts?: string[]; options?: { revalidate?: number | false; tags?: string[] } }[],
  dbQueryMock: vi.fn(),
}));

vi.mock('@/lib/tenantDb', () => ({
  tenantDb: vi.fn(() => ({
    select: vi.fn(() => ({
      maybeSingle: () => dbQueryMock(),
    })),
  })),
}));

vi.mock('next/cache', () => ({
  unstable_cache: (
    fn: (...args: unknown[]) => unknown,
    keyParts?: string[],
    options?: { revalidate?: number | false; tags?: string[] }
  ) => {
    cacheCalls.push({ keyParts, options });
    const memo = new Map<string, unknown>();
    return async (...args: unknown[]) => {
      const key = JSON.stringify(args);
      if (!memo.has(key)) memo.set(key, await fn(...args));
      return memo.get(key);
    };
  },
}));

import { getCachedTenantDeliveryFeeConfig } from '@/lib/deliveryFeeConfig';
import { tenantDb } from '@/lib/tenantDb';

describe('feeCache - tenant rate cache contract & keying (S2-02)', () => {
  beforeEach(() => {
    dbQueryMock.mockClear();
    vi.mocked(tenantDb).mockClear();
  });

  it('registers the tenant delivery rate with a stable cache key and settings tags', () => {
    const feeConfigCall = cacheCalls.find((call) => call.keyParts?.[0] === 'tenant-delivery-fee-config');

    expect(feeConfigCall).toBeDefined();
    expect(feeConfigCall?.options?.tags).toContain('delivery-fee');
    expect(feeConfigCall?.options?.tags).toContain('settings');
  });

  it('executes the inner tenant query once per tenant within the cached lifetime', async () => {
    dbQueryMock.mockResolvedValue({ data: { delivery_rate_per_km: 18 }, error: null });

    const res1 = await getCachedTenantDeliveryFeeConfig('tenant-A');
    const res2 = await getCachedTenantDeliveryFeeConfig('tenant-A');

    expect(dbQueryMock).toHaveBeenCalledTimes(1);
    expect(res1).toEqual(res2);
    expect(res1.perKmRate).toBe(18);
  });

  it('keys the cache by tenant so A cannot serve B a cached rate', async () => {
    dbQueryMock
      .mockResolvedValueOnce({ data: { delivery_rate_per_km: 12 }, error: null })
      .mockResolvedValueOnce({ data: { delivery_rate_per_km: 20 }, error: null });

    expect((await getCachedTenantDeliveryFeeConfig('tenant-C')).perKmRate).toBe(12);
    expect((await getCachedTenantDeliveryFeeConfig('tenant-D')).perKmRate).toBe(20);
    expect(dbQueryMock).toHaveBeenCalledTimes(2);
    expect(tenantDb).toHaveBeenCalledWith('tenant-C');
    expect(tenantDb).toHaveBeenCalledWith('tenant-D');
  });
});
