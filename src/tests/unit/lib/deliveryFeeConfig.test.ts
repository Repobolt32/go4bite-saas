import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  mockFrom: vi.fn(),
  mockSelect: vi.fn(),
  mockEq: vi.fn(),
  mockMaybeSingle: vi.fn(),
  mockTenantSelect: vi.fn(),
  mockTenantMaybeSingle: vi.fn(),
  mockWarn: vi.fn(),
}));

vi.mock('@/lib/supabaseAdmin', () => ({ supabaseAdmin: { from: mocks.mockFrom } }));
vi.mock('@/lib/tenantDb', () => ({
  tenantDb: vi.fn(() => ({
    select: mocks.mockTenantSelect,
  })),
}));
vi.mock('@/lib/logger', () => ({ logger: { warn: mocks.mockWarn, error: vi.fn(), info: vi.fn(), log: vi.fn() } }));

import { getTenantDeliveryFeeConfig, getMaxDeliveryRadiusKm } from '@/lib/deliveryFeeConfig';
import { tenantDb } from '@/lib/tenantDb';
import { DEFAULT_DELIVERY_FEE_CONFIG } from '@/lib/deliveryFee';

describe('getTenantDeliveryFeeConfig (S2-02)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.mockTenantSelect.mockReturnValue({ maybeSingle: mocks.mockTenantMaybeSingle });
  });

  it('reads delivery_rate_per_km through the tenant gatekeeper', async () => {
    mocks.mockTenantMaybeSingle.mockResolvedValue({
      data: { delivery_rate_per_km: '18' },
      error: null,
    });
    const cfg = await getTenantDeliveryFeeConfig('tenant-A');
    expect(tenantDb).toHaveBeenCalledWith('tenant-A');
    expect(mocks.mockTenantSelect).toHaveBeenCalledWith(
      'restaurant_settings_v2',
      'delivery_rate_per_km',
    );
    expect(cfg).toEqual({ perKmRate: 18 });
  });

  it('falls back to the default when the row is missing', async () => {
    mocks.mockTenantMaybeSingle.mockResolvedValue({ data: null, error: null });
    expect(await getTenantDeliveryFeeConfig('tenant-A')).toEqual(DEFAULT_DELIVERY_FEE_CONFIG);
  });

  it('falls back to the default and warns on a read error', async () => {
    mocks.mockTenantMaybeSingle.mockResolvedValue({ data: null, error: { message: 'boom' } });
    expect(await getTenantDeliveryFeeConfig('tenant-A')).toEqual(DEFAULT_DELIVERY_FEE_CONFIG);
    expect(mocks.mockWarn).toHaveBeenCalled();
  });
});

describe('getMaxDeliveryRadiusKm', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.mockFrom.mockReturnValue({ select: mocks.mockSelect });
    mocks.mockSelect.mockReturnValue({ eq: mocks.mockEq });
    mocks.mockEq.mockReturnValue({ maybeSingle: mocks.mockMaybeSingle });
  });

  it('reads the configured deployment fallback radius', async () => {
    mocks.mockMaybeSingle.mockResolvedValue({ data: { max_delivery_radius: '7' }, error: null });
    expect(await getMaxDeliveryRadiusKm()).toBe(7);
    expect(mocks.mockSelect).toHaveBeenCalledWith('max_delivery_radius');
  });

  it('returns null when the radius is unset or outside the 1-50 km bound', async () => {
    mocks.mockMaybeSingle.mockResolvedValue({ data: null, error: null });
    expect(await getMaxDeliveryRadiusKm()).toBeNull();

    mocks.mockMaybeSingle.mockResolvedValue({ data: { max_delivery_radius: 0 }, error: null });
    expect(await getMaxDeliveryRadiusKm()).toBeNull();

    mocks.mockMaybeSingle.mockResolvedValue({ data: { max_delivery_radius: 51 }, error: null });
    expect(await getMaxDeliveryRadiusKm()).toBeNull();
  });

  it('skips enforcement (null) on a read error and warns', async () => {
    mocks.mockMaybeSingle.mockResolvedValue({ data: null, error: { message: 'boom' } });
    expect(await getMaxDeliveryRadiusKm()).toBeNull();
    expect(mocks.mockWarn).toHaveBeenCalled();
  });
});
