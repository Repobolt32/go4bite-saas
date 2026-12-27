import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  resolveOrderTenant: vi.fn(),
  from: vi.fn(),
  getPublicPaymentConfig: vi.fn(),
  getPublicCheckoutConfig: vi.fn(),
  getActiveOffers: vi.fn(),
}));

vi.mock('@/lib/requestTenant', () => ({
  resolveOrderTenant: () => mocks.resolveOrderTenant(),
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: { from: mocks.from },
}));

vi.mock('@/app/actions/paymentSettingsActions', () => ({
  getPublicPaymentConfig: () => mocks.getPublicPaymentConfig(),
}));

vi.mock('@/app/actions/restaurantProfileActions', () => ({
  getPublicCheckoutConfig: () => mocks.getPublicCheckoutConfig(),
}));

vi.mock('@/app/actions/offerActions', () => ({
  getActiveOffers: () => mocks.getActiveOffers(),
}));

function chainForTenantSettings(
  rowsByTenant: Record<string, Record<string, unknown> | null>,
  shouldError = false,
) {
  let eqTenant: string | null = null;
  let selectCols = '';
  const q: Record<string, unknown> = {};
  q.select = vi.fn((cols: string) => {
    selectCols = cols;
    return q;
  });
  q.eq = vi.fn((col: string, val: string) => {
    if (col === 'restaurant_id') eqTenant = val;
    return q;
  });
  q.maybeSingle = vi.fn(async () => {
    if (shouldError) {
      return { data: null, error: { message: 'db read failed' } };
    }
    const row = eqTenant ? rowsByTenant[eqTenant] ?? null : null;
    if (!row) return { data: null, error: null };
    if (selectCols.includes('cancellation_fee_type')) {
      return {
        data: {
          cancellation_fee_type: row.cancellation_fee_type,
          cancellation_fee: row.cancellation_fee,
        },
        error: null,
      };
    }
    return {
      data: {
        cod_enabled: row.cod_enabled,
        leave_at_door_enabled: row.leave_at_door_enabled,
      },
      error: null,
    };
  });
  return q;
}

describe('getCheckoutBootstrap cancellationPolicy', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getPublicPaymentConfig.mockResolvedValue({
      onlinePayEnabled: true,
      keyId: 'rzp_test_123',
    });
    mocks.getPublicCheckoutConfig.mockResolvedValue({
      success: true,
      data: { taxEnabled: false, gstRate: 5 },
    });
    mocks.getActiveOffers.mockResolvedValue({
      success: true,
      data: [],
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it('returns each tenant cancellation fee settings scoped by resolved tenant', async () => {
    const rowsByTenant: Record<string, Record<string, unknown>> = {
      'tenant-a': {
        cod_enabled: true,
        leave_at_door_enabled: false,
        cancellation_fee_type: 'flat',
        cancellation_fee: 55,
      },
      'tenant-b': {
        cod_enabled: false,
        leave_at_door_enabled: false,
        cancellation_fee_type: 'percentage',
        cancellation_fee: 20,
      },
    };
    mocks.from.mockImplementation((table: string) => {
      if (table === 'restaurant_settings_v2') {
        return chainForTenantSettings(rowsByTenant);
      }
      throw new Error(`Unexpected table: ${table}`);
    });

    const { getCheckoutBootstrap } = await import('@/app/actions/checkoutBootstrapActions');

    mocks.resolveOrderTenant.mockResolvedValueOnce({ tenantId: 'tenant-a', slug: 'a' });
    const resA = await getCheckoutBootstrap();
    expect(resA.success).toBe(true);
    expect(resA.data?.cancellationPolicy).toEqual({
      freeWindowSeconds: 30,
      feeType: 'flat',
      feeValue: 55,
    });

    mocks.resolveOrderTenant.mockResolvedValueOnce({ tenantId: 'tenant-b', slug: 'b' });
    const resB = await getCheckoutBootstrap();
    expect(resB.success).toBe(true);
    expect(resB.data?.cancellationPolicy).toEqual({
      freeWindowSeconds: 30,
      feeType: 'percentage',
      feeValue: 20,
    });
  });

  it('uses deployment CANCEL_FREE_WINDOW_SECONDS when configured', async () => {
    vi.resetModules();
    vi.stubEnv('CANCEL_FREE_WINDOW_SECONDS', '45');
    mocks.resolveOrderTenant.mockResolvedValue({ tenantId: 'tenant-a', slug: 'a' });
    mocks.from.mockImplementation(() =>
      chainForTenantSettings({
        'tenant-a': {
          cod_enabled: true,
          cancellation_fee_type: 'flat',
          cancellation_fee: 0,
        },
      }),
    );

    const { getCheckoutBootstrap } = await import('@/app/actions/checkoutBootstrapActions');
    const res = await getCheckoutBootstrap();

    expect(res.success).toBe(true);
    expect(res.data?.cancellationPolicy).toEqual({
      freeWindowSeconds: 45,
      feeType: 'flat',
      feeValue: 0,
    });
  });

  it('falls back to DEFAULT_CANCELLATION_POLICY when tenant is null or DB read fails', async () => {
    const { getCheckoutBootstrap } = await import('@/app/actions/checkoutBootstrapActions');

    mocks.resolveOrderTenant.mockResolvedValueOnce(null);
    const noTenantRes = await getCheckoutBootstrap();
    expect(noTenantRes.success).toBe(true);
    expect(noTenantRes.data?.cancellationPolicy).toEqual({
      freeWindowSeconds: 30,
      feeType: 'percentage',
      feeValue: 40,
    });

    mocks.resolveOrderTenant.mockResolvedValueOnce({ tenantId: 'tenant-a', slug: 'a' });
    mocks.from.mockImplementation(() => chainForTenantSettings({}, true));
    const dbErrorRes = await getCheckoutBootstrap();
    expect(dbErrorRes.success).toBe(true);
    expect(dbErrorRes.data?.cancellationPolicy).toEqual({
      freeWindowSeconds: 30,
      feeType: 'percentage',
      feeValue: 40,
    });
  });
});
