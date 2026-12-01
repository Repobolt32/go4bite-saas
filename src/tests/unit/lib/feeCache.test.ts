import { describe, it, expect, vi, beforeEach } from 'vitest';

const { cacheCalls, dbQueryMock } = vi.hoisted(() => ({
  cacheCalls: [] as { keyParts?: string[]; options?: { revalidate?: number | false; tags?: string[] } }[],
  dbQueryMock: vi.fn(),
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: {
    from: vi.fn(() => ({
      select: vi.fn(() => ({
        eq: vi.fn(() => ({
          maybeSingle: () => dbQueryMock(),
        })),
      })),
    })),
  },
}));

vi.mock('next/cache', () => ({
  unstable_cache: (
    fn: (...args: unknown[]) => unknown,
    keyParts?: string[],
    options?: { revalidate?: number | false; tags?: string[] }
  ) => {
    cacheCalls.push({ keyParts, options });
    let executed = false;
    let cachedVal: unknown;
    return async (...args: unknown[]) => {
      if (!executed) {
        cachedVal = await fn(...args);
        executed = true;
      }
      return cachedVal;
    };
  },
}));

import { getCachedDeliveryFeeConfig } from '@/lib/deliveryFeeConfig';

describe('feeCache - wrapper-level unstable_cache contract & keying (T4.2)', () => {
  beforeEach(() => {
    dbQueryMock.mockClear();
  });

  it('registers delivery fee config with stable cache key and settings tags', () => {
    const feeConfigCall = cacheCalls.find((call) => call.keyParts?.[0] === 'delivery-fee-config');

    expect(feeConfigCall).toBeDefined();
    expect(feeConfigCall?.keyParts?.[0]).toBe('delivery-fee-config');
    expect(feeConfigCall?.options?.tags).toContain('delivery-fee');
    expect(feeConfigCall?.options?.tags).toContain('settings');
  });

  it('executes the inner database query once when called multiple times within cached lifetime', async () => {
    dbQueryMock.mockResolvedValue({
      data: {
        delivery_fee_upto_2_km: 25,
        delivery_fee_upto_3_km: 40,
        delivery_fee_upto_5_km: 50,
        delivery_fee_after_5_base: 20,
        delivery_fee_after_5_per_km: 8,
      },
      error: null,
    });

    const res1 = await getCachedDeliveryFeeConfig();
    const res2 = await getCachedDeliveryFeeConfig();

    expect(dbQueryMock).toHaveBeenCalledTimes(1);
    expect(res1).toEqual(res2);
    expect(res1.upTo2Km).toBe(25);
  });
});
