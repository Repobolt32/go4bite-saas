import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * S2-02 two-tenant pricing proof at the settings-read seam: each tenant's
 * stored rate produces its own fee, and reading A never returns B's row.
 */
const db = vi.hoisted(() => ({
  rows: new Map<string, { delivery_rate_per_km: number } | null>(),
  tenantSeen: [] as string[],
}));

vi.mock('@/lib/tenantDb', () => ({
  tenantDb: vi.fn((tenantId: string) => {
    db.tenantSeen.push(tenantId);
    return {
      select: () => ({
        maybeSingle: async () => ({ data: db.rows.get(tenantId) ?? null, error: null }),
      }),
    };
  }),
}));

import { getTenantDeliveryFeeConfig } from '@/lib/deliveryFeeConfig';
import { calculateDeliveryFee } from '@/lib/deliveryFee';

describe('delivery rate is per tenant (S2-02 two-tenant proof)', () => {
  beforeEach(() => {
    db.rows.clear();
    db.tenantSeen.length = 0;
    db.rows.set('tenant-A', { delivery_rate_per_km: 12 });
    db.rows.set('tenant-B', { delivery_rate_per_km: 20 });
  });

  it('different tenant rates produce different fees for the same distance', async () => {
    const a = await getTenantDeliveryFeeConfig('tenant-A');
    const b = await getTenantDeliveryFeeConfig('tenant-B');

    expect(a.perKmRate).toBe(12);
    expect(b.perKmRate).toBe(20);
    expect(calculateDeliveryFee(3.2, a)).toBe(48);
    expect(calculateDeliveryFee(3.2, b)).toBe(80);
  });

  it('reads only the requested tenant row — A cannot inherit B settings', async () => {
    expect((await getTenantDeliveryFeeConfig('tenant-A')).perKmRate).toBe(12);
    expect(db.tenantSeen).toEqual(['tenant-A']);

    db.rows.set('tenant-A', { delivery_rate_per_km: 15 });
    expect((await getTenantDeliveryFeeConfig('tenant-B')).perKmRate).toBe(20);
    expect((await getTenantDeliveryFeeConfig('tenant-A')).perKmRate).toBe(15);
  });

  it('a missing tenant row falls back to the default without reading another tenant', async () => {
    db.rows.delete('tenant-A');
    const a = await getTenantDeliveryFeeConfig('tenant-A');
    expect(a.perKmRate).toBe(12);
    expect(db.tenantSeen).toEqual(['tenant-A']);
  });
});
