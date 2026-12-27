// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  verifyAdminSession: vi.fn(),
  requireTenant: vi.fn(),
  tenantDb: vi.fn(),
  supabaseFrom: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  verifyAdminSession: mocks.verifyAdminSession,
}));

vi.mock('@/lib/tenant', async () => {
  const actual = await vi.importActual<typeof import('@/lib/tenant')>('@/lib/tenant');
  return {
    ...actual,
    requireTenant: mocks.requireTenant,
  };
});

vi.mock('@/lib/tenantDb', () => ({
  tenantDb: mocks.tenantDb,
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: {
    from: mocks.supabaseFrom,
  },
}));

import { TenantResolutionError } from '@/lib/tenant';
import { createRapidoDropUrl } from '@/app/actions/rapidoDropActions';
import { verifyRapidoDropToken } from '@/lib/rapidoDropToken';

const ORDER_ID = '123e4567-e89b-12d3-a456-426614174000';
const TENANT_ID = '987e6543-e21b-12d3-a456-426614174999';
const OTHER_TENANT_ID = '111e1111-e11b-11d3-a456-426614174111';

type OrderRow = {
  order_status: string;
  rider_id: string | null;
  deleted_at?: string | null;
  rapido_booked_at?: string | null;
};

let orderResult: { data: OrderRow | null; error: { message: string } | null };
let selectArgs: Array<[string, string]> = [];
let eqFilters: Array<[string, unknown]> = [];

function resetQuery() {
  selectArgs = [];
  eqFilters = [];
  mocks.tenantDb.mockImplementation(() => ({
    select: vi.fn((table: string, columns: string) => {
      selectArgs.push([table, columns]);
      const chain: Record<string, unknown> = {
        eq: vi.fn((column: string, value: unknown) => {
          eqFilters.push([column, value]);
          return chain;
        }),
        maybeSingle: vi.fn(() => Promise.resolve(orderResult)),
        single: vi.fn(() => Promise.resolve(orderResult)),
      };
      return chain;
    }),
  }));
}

describe('createRapidoDropUrl', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-21T10:00:00.000Z'));
    vi.stubEnv('JWT_SECRET', 'test-jwt-secret-must-be-at-least-32-chars-long');
    vi.stubEnv('JWT_RAPIDO_DROP_SECRET', '');
    vi.stubEnv('NEXT_PUBLIC_RESTO_APP_URL', 'https://resto.example.com');
    vi.stubEnv('NEXT_PUBLIC_ALLOWED_ORIGINS', '');
    vi.stubEnv('NODE_ENV', 'test');
    mocks.verifyAdminSession.mockResolvedValue({
      success: true,
      session: { role: 'admin', accountId: 'acct-1', tenantId: TENANT_ID, memberRole: 'owner' },
    });
    mocks.requireTenant.mockResolvedValue({
      id: TENANT_ID,
      slug: 'resto-a',
      name: 'Resto A',
      status: 'active',
      timezone: 'Asia/Kolkata',
      currency: 'INR',
    });
    orderResult = {
      data: { order_status: 'preparing', rider_id: null },
      error: null,
    };
    resetQuery();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  it('rejects unauthenticated callers before tenant resolution or database query', async () => {
    mocks.verifyAdminSession.mockResolvedValue({ success: false, error: 'Unauthorized' });

    const result = await createRapidoDropUrl(ORDER_ID);

    expect(result).toEqual({ success: false, error: 'Unauthorized' });
    expect(mocks.requireTenant).not.toHaveBeenCalled();
    expect(mocks.tenantDb).not.toHaveBeenCalled();
    expect(mocks.supabaseFrom).not.toHaveBeenCalled();
  });

  it('fails closed when tenant resolution throws TenantResolutionError', async () => {
    mocks.requireTenant.mockRejectedValue(new TenantResolutionError('No tenant in request path'));

    const result = await createRapidoDropUrl(ORDER_ID);

    expect(result).toEqual({ success: false, error: 'Unknown restaurant' });
    expect(mocks.tenantDb).not.toHaveBeenCalled();
  });

  it('fails closed when session tenant is missing or does not match resolved request tenant', async () => {
    for (const sessionTenantId of [undefined, OTHER_TENANT_ID]) {
      mocks.verifyAdminSession.mockResolvedValue({
        success: true,
        session: { role: 'admin', accountId: 'acct-1', tenantId: sessionTenantId, memberRole: 'owner' },
      });

      const result = await createRapidoDropUrl(ORDER_ID);

      expect(result).toEqual({ success: false, error: 'Unauthorized' });
      expect(mocks.tenantDb).not.toHaveBeenCalled();
    }
  });

  it('rejects invalid order ids before any database query', async () => {
    for (const badId of ['', 'not-a-uuid', '123', null as unknown as string]) {
      const result = await createRapidoDropUrl(badId);
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error).toMatch(/invalid order/i);
      }
    }
    expect(mocks.tenantDb).not.toHaveBeenCalled();
  });

  it('reads only eligibility fields through tenantDb(tenantId) and fails when order is missing', async () => {
    orderResult = { data: null, error: null };

    const result = await createRapidoDropUrl(ORDER_ID);

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toMatch(/not found/i);
    }
    expect(mocks.supabaseFrom).not.toHaveBeenCalled();
    expect(mocks.tenantDb).toHaveBeenCalledWith(TENANT_ID);
    expect(selectArgs[0]?.[0]).toBe('orders');
    const columns = selectArgs[0]?.[1] ?? '';
    expect(columns).toContain('order_status');
    expect(columns).toContain('rider_id');
    expect(columns).not.toContain('customer_name');
    expect(columns).not.toContain('customer_phone');
    expect(columns).not.toContain('delivery_address');
    expect(eqFilters).toContainEqual(['id', ORDER_ID]);
  });

  it('returns a /drop/<token> URL bound to orderId and tenantId for preparing and ready orders', async () => {
    for (const status of ['preparing', 'ready']) {
      orderResult = { data: { order_status: status, rider_id: null }, error: null };

      const result = await createRapidoDropUrl(ORDER_ID);

      expect(result.success).toBe(true);
      if (!result.success || !result.data) continue;
      expect(result.data.url).toMatch(/^https:\/\/resto\.example\.com\/drop\/.+$/);
      expect(result.data.expiresAt).toBe('2026-12-21T10:30:00.000Z');

      const token = result.data.url.split('/drop/')[1];
      expect(await verifyRapidoDropToken(token)).toEqual({
        valid: true,
        orderId: ORDER_ID,
        restaurantId: TENANT_ID,
      });
    }
  });

  it('accepts an eligible order even when rapido_booked_at is set', async () => {
    orderResult = {
      data: {
        order_status: 'ready',
        rider_id: null,
        rapido_booked_at: '2026-12-21T09:55:00.000Z',
      },
      error: null,
    };

    const result = await createRapidoDropUrl(ORDER_ID);

    expect(result.success).toBe(true);
  });

  it('rejects ineligible statuses, rider-assigned orders, and soft-deleted orders', async () => {
    const cases: OrderRow[] = [
      { order_status: 'confirmed', rider_id: null },
      { order_status: 'out_for_delivery', rider_id: null },
      { order_status: 'delivered', rider_id: null },
      { order_status: 'cancelled', rider_id: null },
      { order_status: 'preparing', rider_id: 'rider-uuid-1' },
      { order_status: 'ready', rider_id: 'rider-uuid-1' },
      { order_status: 'preparing', rider_id: null, deleted_at: '2026-12-21T09:00:00.000Z' },
    ];

    for (const row of cases) {
      orderResult = { data: row, error: null };
      const result = await createRapidoDropUrl(ORDER_ID);
      expect(result.success, JSON.stringify(row)).toBe(false);
    }
  });

  it('surfaces database errors without minting a token', async () => {
    orderResult = { data: null, error: { message: 'boom' } };

    const result = await createRapidoDropUrl(ORDER_ID);

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toMatch(/failed to load/i);
    }
  });

  it('fails cleanly when the app base URL is unset in production', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('NEXT_PUBLIC_RESTO_APP_URL', '');
    vi.stubEnv('NEXT_PUBLIC_ALLOWED_ORIGINS', '');

    const result = await createRapidoDropUrl(ORDER_ID);

    expect(result).toEqual({ success: false, error: 'App URL is not configured' });
  });
});
