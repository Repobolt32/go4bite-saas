import { describe, it, expect, beforeEach, vi } from 'vitest';

const db = vi.hoisted(() => ({ from: vi.fn() }));
const authMocks = vi.hoisted(() => ({ verifyAdminSession: vi.fn() }));
const credsMocks = vi.hoisted(() => ({ getDeploymentTenantId: vi.fn() }));
const otpMocks = vi.hoisted(() => ({ decryptPickupOtp: vi.fn() }));

vi.mock('@/lib/supabaseAdmin', () => ({ supabaseAdmin: { from: db.from } }));
vi.mock('@/lib/auth', () => ({ verifyAdminSession: authMocks.verifyAdminSession }));
vi.mock('@/lib/razorpayCredentials', () => ({ getDeploymentTenantId: credsMocks.getDeploymentTenantId }));
vi.mock('@/lib/pickupOtp', () => ({ decryptPickupOtp: otpMocks.decryptPickupOtp }));
vi.mock('@/lib/logger', () => ({
  logger: { log: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));

import { getOrderForPrint } from '@/app/actions/printActions';

const ORDER_ID = '00000000-0000-0000-0000-000000000001';
const TENANT = '00000000-0000-0000-0000-0000000000aa';

const orderRow = {
  id: ORDER_ID,
  friendly_id: '142',
  customer_name: 'Shubh Kumar',
  customer_phone: '9876543210',
  delivery_address: 'Ram Nagar Colony, Pune',
  items: [{ id: 'x', name: 'Chicken Chilli Dry', price: 399, quantity: 1 }],
  itemsSubtotalIgnored: null,
  total_amount: 419,
  discount_amount: 0,
  delivery_fee: 20,
  payment_method: 'online',
  payment_status: 'paid',
  order_status: 'preparing',
  created_at: '2026-10-09T07:01:00.000Z',
};

const profileRow = {
  name: 'Test Restaurant', phone: '9876543210', address: '12 Test Street',
  city: 'Pune', state: 'Maharashtra', pincode: '411001', gstin: '07ABCDE1234F1Z5',
  fssai_license: '12345678901234', gst_rate: 5, bill_footer: 'Thanks', tax_enabled: true,
};

function mockTables(
  order: Partial<typeof orderRow> | null,
  profile: typeof profileRow | null,
  codeRow: { code_enc: string; closed_at: string | null } | null = null,
) {
  db.from.mockImplementation((table: string) => ({
    select: () => ({
      eq: () => ({
        maybeSingle: async () => ({
          data:
            table === 'orders'
              ? (order ?? null)
              : table === 'order_pickup_codes'
                ? codeRow
                : profile,
          error: null,
        }),
      }),
    }),
  }));
}

beforeEach(() => {
  authMocks.verifyAdminSession.mockReset().mockResolvedValue({ success: true });
  credsMocks.getDeploymentTenantId.mockReset().mockResolvedValue(TENANT);
  otpMocks.decryptPickupOtp.mockReset().mockReturnValue('482913');
  db.from.mockReset();
});

describe('getOrderForPrint', () => {
  it('rejects unauthorized', async () => {
    authMocks.verifyAdminSession.mockResolvedValue({ success: false, error: 'Unauthorized' });
    expect(await getOrderForPrint(ORDER_ID)).toEqual({ success: false, error: 'Unauthorized' });
    expect(db.from).not.toHaveBeenCalled();
  });

  it('rejects invalid UUID', async () => {
    const res = await getOrderForPrint('not-a-uuid');
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/invalid/i);
  });

  it('rejects cancelled orders', async () => {
    mockTables({ ...orderRow, order_status: 'cancelled' }, profileRow);
    const res = await getOrderForPrint(ORDER_ID);
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/cancelled/i);
  });

  it('returns full DTO with parsed items and inclusive subtotal', async () => {
    mockTables(orderRow, profileRow);
    const res = await getOrderForPrint(ORDER_ID);
    expect(res.success).toBe(true);
    expect(res.data).toMatchObject({
      orderNo: '#142',
      customerName: 'Shubh Kumar',
      itemsSubtotal: 399,
      totalAmount: 419,
      deliveryFee: 20,
      paymentStatus: 'paid',
      restaurant: {
        name: 'Test Restaurant', gstin: '07ABCDE1234F1Z5', fssaiLicense: '12345678901234',
        gstRate: 5, billFooter: 'Thanks', taxEnabled: true,
      },
    });
    expect(res.data?.items).toEqual([{ name: 'Chicken Chilli Dry', price: 399, quantity: 1 }]);
  });

  it('carries a non-paid payment_status through to the DTO', async () => {
    mockTables({ ...orderRow, payment_status: 'pending' }, profileRow);
    const res = await getOrderForPrint(ORDER_ID);
    expect(res.success).toBe(true);
    expect(res.data?.paymentStatus).toBe('pending');
  });

  it('parses items when stored as JSON string', async () => {
    mockTables(
      { ...orderRow, items: JSON.stringify(orderRow.items) as never },
      { ...profileRow, tax_enabled: false }
    );
    const res = await getOrderForPrint(ORDER_ID);
    expect(res.success).toBe(true);
    expect(res.data?.items[0].name).toBe('Chicken Chilli Dry');
    expect(res.data?.restaurant.taxEnabled).toBe(false);
  });

  it('survives missing profile row with empty restaurant defaults', async () => {
    mockTables(orderRow, null);
    const res = await getOrderForPrint(ORDER_ID);
    expect(res.success).toBe(true);
    expect(res.data?.restaurant).toEqual({
      name: '', address: '', city: '', state: '', pincode: '', phone: '', gstin: '',
      fssaiLicense: '', gstRate: 5, billFooter: '', taxEnabled: false,
    });
  });

  it('attaches the active pickup code for a preparing order', async () => {
    mockTables(orderRow, profileRow, { code_enc: 'enc', closed_at: null });
    const res = await getOrderForPrint(ORDER_ID);
    expect(res.success).toBe(true);
    expect(res.data?.pickupCode).toBe('482913');
    expect(otpMocks.decryptPickupOtp).toHaveBeenCalledWith('enc');
  });

  it('attaches the active pickup code for a ready order too', async () => {
    mockTables({ ...orderRow, order_status: 'ready' }, profileRow, { code_enc: 'enc', closed_at: null });
    const res = await getOrderForPrint(ORDER_ID);
    expect(res.success).toBe(true);
    expect(res.data?.pickupCode).toBe('482913');
    expect(otpMocks.decryptPickupOtp).toHaveBeenCalledWith('enc');
  });

  it('omits the code when it cannot be decrypted', async () => {
    mockTables(orderRow, profileRow, { code_enc: 'enc', closed_at: null });
    otpMocks.decryptPickupOtp.mockReturnValue(null);
    const res = await getOrderForPrint(ORDER_ID);
    expect(res.success).toBe(true);
    expect(res.data?.pickupCode).toBeUndefined();
    expect(otpMocks.decryptPickupOtp).toHaveBeenCalledWith('enc');
  });

  it('omits the code when it is closed (dispatched or cancelled)', async () => {
    mockTables(orderRow, profileRow, { code_enc: 'enc', closed_at: '2026-10-09T07:05:00.000Z' });
    const res = await getOrderForPrint(ORDER_ID);
    expect(res.success).toBe(true);
    expect(res.data?.pickupCode).toBeUndefined();
    expect(otpMocks.decryptPickupOtp).not.toHaveBeenCalled();
  });

  it('omits the code when no code row exists (pre-accept KOT print)', async () => {
    mockTables(orderRow, profileRow, null);
    const res = await getOrderForPrint(ORDER_ID);
    expect(res.success).toBe(true);
    expect(res.data?.pickupCode).toBeUndefined();
  });

  it('omits the code for post-dispatch orders even if a row lingers', async () => {
    mockTables({ ...orderRow, order_status: 'out_for_delivery' }, profileRow, {
      code_enc: 'enc',
      closed_at: null,
    });
    const res = await getOrderForPrint(ORDER_ID);
    expect(res.success).toBe(true);
    expect(res.data?.pickupCode).toBeUndefined();
    expect(otpMocks.decryptPickupOtp).not.toHaveBeenCalled();
  });

  it('still prints when the pickup code read fails', async () => {
    db.from.mockImplementation((table: string) => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () =>
            table === 'orders'
              ? { data: orderRow, error: null }
              : table === 'order_pickup_codes'
                ? { data: null, error: { message: 'boom' } }
                : { data: profileRow, error: null },
        }),
      }),
    }));
    const res = await getOrderForPrint(ORDER_ID);
    expect(res.success).toBe(true);
    expect(res.data?.pickupCode).toBeUndefined();
  });
});
