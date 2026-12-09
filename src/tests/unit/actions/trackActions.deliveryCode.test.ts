// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  mockFrom: vi.fn(),
  mockRpc: vi.fn(),
  verifyCustomerSession: vi.fn(),
  cookieSet: vi.fn(),
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: {
    from: mocks.mockFrom,
    rpc: mocks.mockRpc,
  },
}));

vi.mock('@/lib/auth', () => ({
  verifyCustomerSession: mocks.verifyCustomerSession,
}));

vi.mock('@/lib/logger', () => ({
  logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock('@/lib/rateLimit', () => ({
  rateLimit: vi.fn(() => ({ allowed: true, remaining: 39 })),
}));

vi.mock('next/headers', () => ({
  headers: vi.fn().mockResolvedValue(new Headers()),
  cookies: vi.fn().mockResolvedValue({
    get: vi.fn(),
    set: mocks.cookieSet,
    delete: vi.fn(),
  }),
}));

import { getOrderTrackingData } from '@/app/actions/trackActions';
import { buildDeliveryCode } from '@/lib/deliveryCode';

const ORDER_A = '11111111-1111-4111-8111-111111111111';
const ORDER_B = '22222222-2222-4222-8222-222222222222';

function makePermissiveOrderRow(overrides: Record<string, unknown> = {}) {
  const { code, hash, encrypted } = buildDeliveryCode(ORDER_A);
  return {
    code,
    row: {
      id: ORDER_A,
      friendly_id: 'ORD-43',
      customer_name: 'Maya',
      customer_phone: '9876543210',
      delivery_address: '43 Track Lane',
      items: [{ name: 'Bowl', price: 200, quantity: 1 }],
      total_amount: 200,
      payment_method: 'cod',
      payment_status: 'pending',
      order_status: 'out_for_delivery',
      lat: 24.79,
      lng: 85.01,
      distance_km: 2,
      duration_seconds: 300,
      eta_minutes: 10,
      created_at: '2026-11-27T09:30:00.000Z',
      accepted_at: '2026-11-27T09:32:00.000Z',
      prep_deadline: null,
      food_ready_at: null,
      rider_id: null,
      rider_phone: null,
      rider_accepted_at: null,
      rider_started_at: '2026-11-27T09:40:00.000Z',
      delivered_at: null,
      cancelled_by: null,
      cancel_reason: null,
      customer_help_message: null,
      refund_status: null,
      cancellation_stage: null,
      cancellation_refund_amount: null,
      tracking_url: null,
      latest_lat: null,
      latest_lng: null,
      delivery_fee: 0,
      discount_amount: 0,
      rapido_booked_at: null,
      route_polyline: null,
      restaurant_id: null,
      tax_amount: 0,
      tax_rate: 0,
      delivery_code_required: true,
      delivery_code_hash: hash,
      delivery_code_encrypted: encrypted,
      delivery_code_verified_at: null,
      delivery_code_attempts: 0,
      delivery_code_locked_until: null,
      ...overrides,
    },
  };
}

function installDb(row: Record<string, unknown>) {
  mocks.mockFrom.mockImplementation(() => ({
    select: () => ({
      eq: () => ({
        single: () => Promise.resolve({ data: row, error: null }),
      }),
    }),
  }));
}

describe('VC-4.3 (tracker half): customer delivery code reveal and isolation', () => {
  const prevEnv = { ...process.env };

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.DELIVERY_CODE_SECRET = 'vc43-delivery-code-secret-32chars!';
    mocks.mockRpc.mockResolvedValue({ data: '2026-11-27T09:45:00.000Z', error: null });
    mocks.verifyCustomerSession.mockResolvedValue({
      success: true,
      session: { phone: '', orderIds: [ORDER_A], phoneVerified: false },
    });
  });

  afterEach(() => {
    process.env = { ...prevEnv };
  });

  it('reveals 4-digit deliveryCode only when out_for_delivery, required, and unverified, and never leaks hash/ciphertext in order', async () => {
    const { code, row } = makePermissiveOrderRow();
    installDb(row);

    const res = await getOrderTrackingData(ORDER_A);

    expect(res.success).toBe(true);
    if (!res.success) return;
    expect(res.deliveryCode).toBe(code);
    expect(res.deliveryCode).toMatch(/^\d{4}$/);
    expect(mocks.cookieSet).not.toHaveBeenCalled();

    const orderJson = JSON.stringify(res.order);
    expect(orderJson).not.toContain('delivery_code_hash');
    expect(orderJson).not.toContain('delivery_code_encrypted');
    expect(orderJson).not.toContain('delivery_code_attempts');
    expect(orderJson).not.toContain('delivery_code_locked_until');
    expect(orderJson).not.toContain(row.delivery_code_hash as string);
    expect(orderJson).not.toContain(row.delivery_code_encrypted as string);
    expect(orderJson).not.toContain(code);
  });

  it('returns deliveryCode=null before handover (confirmed/preparing/ready), after verification, and in terminal statuses', async () => {
    for (const status of ['created', 'confirmed', 'preparing', 'ready', 'delivered', 'cancelled']) {
      const { row } = makePermissiveOrderRow({ order_status: status });
      installDb(row);
      const res = await getOrderTrackingData(ORDER_A);
      expect(res.success).toBe(true);
      if (res.success) {
        expect(res.deliveryCode).toBeNull();
      }
    }

    const { row: verifiedRow } = makePermissiveOrderRow({
      order_status: 'out_for_delivery',
      delivery_code_verified_at: '2026-11-27T09:50:00.000Z',
    });
    installDb(verifiedRow);
    const verifiedRes = await getOrderTrackingData(ORDER_A);
    expect(verifiedRes.success).toBe(true);
    if (verifiedRes.success) {
      expect(verifiedRes.deliveryCode).toBeNull();
    }

    const { row: legacyRow } = makePermissiveOrderRow({
      order_status: 'out_for_delivery',
      delivery_code_required: false,
    });
    installDb(legacyRow);
    const legacyRes = await getOrderTrackingData(ORDER_A);
    expect(legacyRes.success).toBe(true);
    if (legacyRes.success) {
      expect(legacyRes.deliveryCode).toBeNull();
    }
  });

  it('refuses unauthenticated callers and wrong-order sessions before querying orders', async () => {
    const { row } = makePermissiveOrderRow({ id: ORDER_B });
    installDb(row);

    mocks.verifyCustomerSession.mockResolvedValueOnce({ success: false });
    const noSession = await getOrderTrackingData(ORDER_B);
    expect(noSession).toEqual({ success: false, reason: 'not_found' });
    expect(mocks.mockFrom).not.toHaveBeenCalled();

    // Session owns ORDER_A; caller asks for ORDER_B while permissive DB would return ORDER_B
    mocks.verifyCustomerSession.mockResolvedValueOnce({
      success: true,
      session: { phone: '', orderIds: [ORDER_A], phoneVerified: false },
    });
    const wrongOrder = await getOrderTrackingData(ORDER_B);
    expect(wrongOrder).toEqual({ success: false, reason: 'not_found' });
    expect(mocks.mockFrom).not.toHaveBeenCalled();
  });
});

