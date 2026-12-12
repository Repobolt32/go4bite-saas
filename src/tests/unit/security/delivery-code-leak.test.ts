// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  mockFrom: vi.fn(),
  orderSelects: [] as string[],
  verifyRiderToken: vi.fn(),
  verifyAdminSession: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  verifyRiderToken: mocks.verifyRiderToken,
  verifyRiderSession: vi.fn().mockResolvedValue({ success: false }),
  verifyAdminSession: mocks.verifyAdminSession,
  signRiderSession: vi.fn(),
  refreshRiderToken: vi.fn(),
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: { from: mocks.mockFrom },
}));

vi.mock('@/lib/logger', () => ({
  logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import {
  getRiderActiveOrders,
  getRiderActiveOrder,
  getRiderDashboardData,
} from '@/app/actions/riderActions.server';

const RIDER_ID = '22222222-2222-4222-8222-222222222222';
const RIDER_TENANT = '33333333-3333-4333-8333-333333333333';
const ORDER_ID = '11111111-1111-4111-8111-111111111111';

const SENSITIVE_FIELDS = [
  'delivery_code_hash',
  'delivery_code_encrypted',
  'delivery_code_attempts',
  'delivery_code_locked_until',
  'delivery_code_verified_at',
  'pickup_otp_hash',
];

const PERMISSIVE_ORDER_ROW = {
  id: ORDER_ID,
  friendly_id: 'ORD-101',
  order_status: 'out_for_delivery',
  customer_name: 'Riya',
  delivery_address: '10 Park Street',
  distance_km: 2.2,
  rider_earning: 40,
  lat: 24.79,
  lng: 85.01,
  manual_dispatch: false,
  batch_id: null,
  batch_index: null,
  rider_accepted_at: '2026-11-27T09:40:00.000Z',
  rider_id: RIDER_ID,
  delivery_code_required: true,
  // Sensitive fields that a permissive DB row might return:
  delivery_code_hash: 'deadbeef'.repeat(8),
  delivery_code_encrypted: 'v1.secretiv.secrettag.secretcipher',
  delivery_code_attempts: 3,
  delivery_code_locked_until: '2026-11-27T10:15:00.000Z',
  delivery_code_verified_at: '2026-11-27T09:58:00.000Z',
  pickup_otp_hash: 'cafebabe'.repeat(8),
  delivery_code: '654321',
};

function installPermissiveDb() {
  mocks.orderSelects.length = 0;
  mocks.mockFrom.mockImplementation((table: string) => {
    const chain: Record<string, unknown> = {};
    let isDeliveredStatsQuery = false;

    chain.select = (cols: string) => {
      if (table === 'orders') {
        mocks.orderSelects.push(cols);
      }
      return chain;
    };
    chain.eq = (col: string, val: unknown) => {
      if (table === 'orders' && col === 'order_status' && val === 'delivered') {
        isDeliveredStatsQuery = true;
      }
      return chain;
    };
    chain.not = () => chain;
    chain.gte = () => chain;
    chain.in = () => chain;
    chain.order = () => chain;
    chain.limit = () =>
      Promise.resolve({
        data: isDeliveredStatsQuery ? [] : [PERMISSIVE_ORDER_ROW],
        error: null,
      });
    chain.single = () =>
      Promise.resolve({
        data:
          table === 'riders'
            ? {
                id: RIDER_ID,
                total_deliveries: 1,
                total_earnings: 40,
                rider_memberships: [
                  { id: 'membership-a', restaurant_id: RIDER_TENANT, status: 'active' },
                ],
              }
            : PERMISSIVE_ORDER_ROW,
        error: null,
      });
    chain.then = (resolve: (v: unknown) => void) =>
      Promise.resolve({
        data: isDeliveredStatsQuery ? [] : table === 'order_returns' ? [] : [PERMISSIVE_ORDER_ROW],
        error: null,
      }).then(resolve);

    return chain;
  });
}

function assertNoSensitiveFields(payload: unknown) {
  const serialized = JSON.stringify(payload);
  for (const field of SENSITIVE_FIELDS) {
    expect(serialized).not.toContain(field);
  }
  expect(serialized).not.toContain('deadbeef');
  expect(serialized).not.toContain('v1.secretiv');
  expect(serialized).not.toContain('cafebabe');
  expect(serialized).not.toContain('654321');
  expect(serialized).not.toContain('"delivery_code"');
}

describe('VC-4.3 (rider half): active order queries never leak delivery code secrets', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.verifyAdminSession.mockResolvedValue({ success: false });
    mocks.verifyRiderToken.mockResolvedValue({ success: true, session: { id: RIDER_ID } });
    installPermissiveDb();
  });

  it('getRiderActiveOrders uses an explicit non-* column allowlist and strips sensitive fields', async () => {
    const res = await getRiderActiveOrders(RIDER_ID, 'valid_token');

    expect(res.data).toHaveLength(1);
    expect(res.data[0].delivery_code_required).toBe(true);
    expect(res.data[0].id).toBe(ORDER_ID);
    assertNoSensitiveFields(res);

    expect(mocks.orderSelects.length).toBeGreaterThan(0);
    for (const sel of mocks.orderSelects) {
      expect(sel.trim()).not.toBe('*');
      for (const field of SENSITIVE_FIELDS) {
        expect(sel).not.toContain(field);
      }
    }
  });

  it('getRiderDashboardData strips sensitive fields from activeOrders', async () => {
    const res = await getRiderDashboardData('valid_token', RIDER_ID);

    expect(res.success).toBe(true);
    expect(res.activeOrders).toHaveLength(1);
    expect(res.activeOrders![0].delivery_code_required).toBe(true);
    assertNoSensitiveFields(res);
  });

  it('getRiderActiveOrder uses an explicit non-* column allowlist and strips sensitive fields', async () => {
    const res = await getRiderActiveOrder(RIDER_ID, 'valid_token');

    expect(res).not.toBeNull();
    expect((res as Record<string, unknown>).delivery_code_required).toBe(true);
    assertNoSensitiveFields(res);

    expect(mocks.orderSelects.length).toBeGreaterThan(0);
    for (const sel of mocks.orderSelects) {
      expect(sel.trim()).not.toBe('*');
      for (const field of SENSITIVE_FIELDS) {
        expect(sel).not.toContain(field);
      }
    }
  });
});

