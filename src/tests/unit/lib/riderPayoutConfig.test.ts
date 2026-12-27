import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  mockMaybeSingle: vi.fn(),
  mockSelect: vi.fn(),
  mockTenantDb: vi.fn(),
  mockAdminFrom: vi.fn(),
}));

vi.mock('@/lib/tenantDb', () => ({
  tenantDb: mocks.mockTenantDb,
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: { from: mocks.mockAdminFrom },
}));

vi.mock('@/lib/logger', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), log: vi.fn() },
}));

import { getRiderPayoutConfig } from '@/lib/riderPayoutConfig';
import { DEFAULT_RIDER_PAYOUT } from '@/lib/riderPayout';
import { logger } from '@/lib/logger';

describe('getRiderPayoutConfig', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.mockTenantDb.mockReturnValue({ select: mocks.mockSelect });
    mocks.mockSelect.mockReturnValue({ maybeSingle: mocks.mockMaybeSingle });
  });

  it('reads rider_base_rate_per_km, return pay, and peak pay columns from restaurant_settings_v2 via tenantDb(tenantId)', async () => {
    mocks.mockMaybeSingle.mockResolvedValue({
      data: {
        rider_base_rate_per_km: 18,
        return_pay_enabled: true,
        return_pay_per_km: 5,
        peak_pay_enabled: true,
        peak_pay_start: '19:00',
        peak_pay_end: '22:00',
        peak_pay_amount: 25,
      },
      error: null,
    });

    await expect(getRiderPayoutConfig('tenant-1')).resolves.toEqual({
      perKmRate: 18,
      returnPayEnabled: true,
      returnPayPerKm: 5,
      peakPayEnabled: true,
      peakPayStart: '19:00',
      peakPayEnd: '22:00',
      peakPayAmount: 25,
    });
    expect(mocks.mockTenantDb).toHaveBeenCalledWith('tenant-1');
    expect(mocks.mockSelect).toHaveBeenCalledWith(
      'restaurant_settings_v2',
      'rider_base_rate_per_km, return_pay_enabled, return_pay_per_km, peak_pay_enabled, peak_pay_start, peak_pay_end, peak_pay_amount',
    );
    expect(mocks.mockAdminFrom).not.toHaveBeenCalled();
  });

  it('returns DEFAULT_RIDER_PAYOUT without querying DB when tenantId is missing', async () => {
    await expect(getRiderPayoutConfig(null)).resolves.toEqual(DEFAULT_RIDER_PAYOUT);
    await expect(getRiderPayoutConfig(undefined)).resolves.toEqual(DEFAULT_RIDER_PAYOUT);
    await expect(getRiderPayoutConfig('')).resolves.toEqual(DEFAULT_RIDER_PAYOUT);
    expect(mocks.mockTenantDb).not.toHaveBeenCalled();
    expect(mocks.mockAdminFrom).not.toHaveBeenCalled();
  });

  it('falls back to defaults on a read error', async () => {
    mocks.mockMaybeSingle.mockResolvedValue({ data: null, error: { message: 'boom' } });

    await expect(getRiderPayoutConfig('tenant-1')).resolves.toEqual(DEFAULT_RIDER_PAYOUT);
    expect(logger.warn).toHaveBeenCalled();
  });

  it('falls back to defaults on invalid stored values', async () => {
    mocks.mockMaybeSingle.mockResolvedValue({
      data: { rider_base_rate_per_km: 0 },
      error: null,
    });

    await expect(getRiderPayoutConfig('tenant-1')).resolves.toEqual(DEFAULT_RIDER_PAYOUT);
  });

  it('falls back to defaults when the query throws', async () => {
    mocks.mockMaybeSingle.mockRejectedValue(new Error('network'));

    await expect(getRiderPayoutConfig('tenant-1')).resolves.toEqual(DEFAULT_RIDER_PAYOUT);
  });
});
