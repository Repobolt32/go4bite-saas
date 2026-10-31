import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  mockMaybeSingle: vi.fn(),
  mockEq: vi.fn(),
  mockSelect: vi.fn(),
  mockFrom: vi.fn(),
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: { from: mocks.mockFrom },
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
    mocks.mockFrom.mockReturnValue({ select: mocks.mockSelect });
    mocks.mockSelect.mockReturnValue({ eq: mocks.mockEq });
    mocks.mockEq.mockReturnValue({ maybeSingle: mocks.mockMaybeSingle });
  });

  it('reads the three columns from app_settings id=global', async () => {
    mocks.mockMaybeSingle.mockResolvedValue({
      data: { rider_pay_up_to_2_km: 25, rider_pay_up_to_3_5_km: 45, rider_pay_per_km: 15 },
      error: null,
    });

    await expect(getRiderPayoutConfig()).resolves.toEqual({
      upTo2Km: 25,
      upTo3_5Km: 45,
      perKmRate: 15,
    });
    expect(mocks.mockFrom).toHaveBeenCalledWith('app_settings');
    expect(mocks.mockSelect).toHaveBeenCalledWith(
      'rider_pay_up_to_2_km, rider_pay_up_to_3_5_km, rider_pay_per_km',
    );
    expect(mocks.mockEq).toHaveBeenCalledWith('id', 'global');
  });

  it('falls back to defaults on a read error', async () => {
    mocks.mockMaybeSingle.mockResolvedValue({ data: null, error: { message: 'boom' } });

    await expect(getRiderPayoutConfig()).resolves.toEqual(DEFAULT_RIDER_PAYOUT);
    expect(logger.warn).toHaveBeenCalled();
  });

  it('falls back to defaults on invalid stored values', async () => {
    mocks.mockMaybeSingle.mockResolvedValue({
      data: { rider_pay_up_to_2_km: 30, rider_pay_up_to_3_5_km: 40, rider_pay_per_km: 1 },
      error: null,
    });

    await expect(getRiderPayoutConfig()).resolves.toEqual(DEFAULT_RIDER_PAYOUT);
  });

  it('falls back to defaults when the query throws', async () => {
    mocks.mockMaybeSingle.mockRejectedValue(new Error('network'));

    await expect(getRiderPayoutConfig()).resolves.toEqual(DEFAULT_RIDER_PAYOUT);
  });
});
