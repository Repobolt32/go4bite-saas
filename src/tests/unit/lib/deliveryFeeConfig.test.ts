import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  mockFrom: vi.fn(),
  mockSelect: vi.fn(),
  mockEq: vi.fn(),
  mockMaybeSingle: vi.fn(),
  mockWarn: vi.fn(),
}));

vi.mock('@/lib/supabaseAdmin', () => ({ supabaseAdmin: { from: mocks.mockFrom } }));
vi.mock('@/lib/logger', () => ({ logger: { warn: mocks.mockWarn, error: vi.fn(), info: vi.fn(), log: vi.fn() } }));

import { getDeliveryFeeConfig, getMaxDeliveryRadiusKm } from '@/lib/deliveryFeeConfig';
import { DEFAULT_DELIVERY_FEE_CONFIG } from '@/lib/deliveryFee';

describe('getDeliveryFeeConfig', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.mockFrom.mockReturnValue({ select: mocks.mockSelect });
    mocks.mockSelect.mockReturnValue({ eq: mocks.mockEq });
    mocks.mockEq.mockReturnValue({ maybeSingle: mocks.mockMaybeSingle });
  });

  it('reads the five fee columns from app_settings id=global', async () => {
    mocks.mockMaybeSingle.mockResolvedValue({
      data: { delivery_fee_upto_2_km: '40', delivery_fee_upto_3_km: '50', delivery_fee_upto_5_km: '60', delivery_fee_after_5_base: '20', delivery_fee_after_5_per_km: '9' },
      error: null,
    });
    const cfg = await getDeliveryFeeConfig();
    expect(mocks.mockFrom).toHaveBeenCalledWith('app_settings');
    expect(mocks.mockSelect).toHaveBeenCalledWith('delivery_fee_upto_2_km, delivery_fee_upto_3_km, delivery_fee_upto_5_km, delivery_fee_after_5_base, delivery_fee_after_5_per_km');
    expect(mocks.mockEq).toHaveBeenCalledWith('id', 'global');
    expect(cfg).toEqual({ upTo2Km: 40, upTo3Km: 50, upTo5Km: 60, after5Base: 20, after5PerKm: 9 });
  });

  it('falls back to defaults on a read error and warns', async () => {
    mocks.mockMaybeSingle.mockResolvedValue({ data: null, error: { message: 'boom' } });
    expect(await getDeliveryFeeConfig()).toEqual(DEFAULT_DELIVERY_FEE_CONFIG);
    expect(mocks.mockWarn).toHaveBeenCalled();
  });

  it('falls back to defaults when the row is missing', async () => {
    mocks.mockMaybeSingle.mockResolvedValue({ data: null, error: null });
    expect(await getDeliveryFeeConfig()).toEqual(DEFAULT_DELIVERY_FEE_CONFIG);
  });

  it('falls back to defaults when the query throws and warns', async () => {
    mocks.mockMaybeSingle.mockRejectedValue(new Error('network'));
    expect(await getDeliveryFeeConfig()).toEqual(DEFAULT_DELIVERY_FEE_CONFIG);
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

  it('reads the configured service radius', async () => {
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
