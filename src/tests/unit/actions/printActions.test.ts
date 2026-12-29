import { describe, it, expect, beforeEach, vi } from 'vitest';

const db = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn() }));
const authMocks = vi.hoisted(() => ({ verifyAdminSession: vi.fn() }));
const otpMocks = vi.hoisted(() => ({ decryptPickupOtp: vi.fn() }));

vi.mock('@/lib/supabaseAdmin', () => ({ supabaseAdmin: db }));
vi.mock('@/lib/auth', () => ({ verifyAdminSession: authMocks.verifyAdminSession }));
vi.mock('@/lib/pickupOtp', () => ({ decryptPickupOtp: otpMocks.decryptPickupOtp }));
vi.mock('@/lib/logger', () => ({
  logger: { log: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));

import { getOrderForPrint } from '@/app/actions/printActions';

const ORDER_ID = '00000000-0000-0000-0000-000000000001';
const TENANT = '00000000-0000-0000-0000-0000000000aa';

const orderRow = {
  id: ORDER_ID,
  tax_amount: null as number | null,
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
  rowTenant = TENANT,
  pickupError: { message: string } | null = null,
) {
  db.from.mockImplementation((table: string) => {
    const filters = new Map<string, string>();
    const query = {
      eq: (column: string, value: string) => {
        filters.set(column, value);
        return query;
      },
      maybeSingle: async () => {
        const matchesTenant = filters.get('restaurant_id') === rowTenant;
        const matchesOrder = filters.get(table === 'orders' ? 'id' : 'order_id') === ORDER_ID;
        if (!matchesTenant) return { data: null, error: null };
        if (table === 'orders') return { data: matchesOrder ? order : null, error: null };
        if (table === 'order_pickup_codes') {
          return { data: matchesOrder ? codeRow : null, error: pickupError };
        }
        return { data: profile, error: null };
      },
    };
    return { select: () => query };
  });
}

beforeEach(() => {
  authMocks.verifyAdminSession.mockReset().mockResolvedValue({ success: true, session: { tenantId: TENANT } });
  otpMocks.decryptPickupOtp.mockReset().mockReturnValue('482913');
  db.from.mockReset();
  db.rpc.mockReset().mockResolvedValue({
    data: [{ invoice_number: 'INV/26-27/0001', invoice_fy: '26-27' }],
    error: null,
  });
});

describe('getOrderForPrint', () => {
  it('rejects unauthorized', async () => {
    authMocks.verifyAdminSession.mockResolvedValue({ success: false, error: 'Unauthorized' });
    expect(await getOrderForPrint(ORDER_ID)).toEqual({ success: false, error: 'Unauthorized' });
    expect(db.from).not.toHaveBeenCalled();
  });

  it('refuses a successful session with no tenantId before any database query', async () => {
    authMocks.verifyAdminSession.mockResolvedValueOnce({ success: true, session: {} });
    expect(await getOrderForPrint(ORDER_ID)).toEqual({
      success: false,
      error: 'Unauthorized',
    });
    expect(db.from).not.toHaveBeenCalled();
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it('refuses a successful session with no tenantId for KOT and bill prints', async () => {
    authMocks.verifyAdminSession.mockResolvedValue({ success: true, session: { role: 'admin' } });
    expect(await getOrderForPrint(ORDER_ID, 'kot')).toEqual({
      success: false,
      error: 'Unauthorized',
    });
    expect(await getOrderForPrint(ORDER_ID, 'bill')).toEqual({
      success: false,
      error: 'Unauthorized',
    });
    expect(db.from).not.toHaveBeenCalled();
    expect(db.rpc).not.toHaveBeenCalled();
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
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it('refuses another tenant’s order', async () => {
    mockTables(orderRow, profileRow, null, '00000000-0000-0000-0000-0000000000bb');
    expect(await getOrderForPrint(ORDER_ID)).toEqual({ success: false, error: 'Order not found' });
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it('allocates an invoice for a default bill using the session tenant', async () => {
    mockTables(orderRow, profileRow);
    const res = await getOrderForPrint(ORDER_ID);
    expect(res.data?.invoiceNo).toBe('INV/26-27/0001');
    expect(db.rpc).toHaveBeenCalledWith('allocate_order_invoice_number', {
      p_restaurant_id: TENANT, p_order_id: ORDER_ID,
    });
  });

  it.each([
    { kind: 'bill', tax: 12, enabled: false, expected: 'INV/26-27/0001' },
    { kind: 'bill', tax: 0, enabled: true, expected: undefined },
    { kind: 'bill', tax: null, enabled: false, expected: undefined },
    { kind: 'kot', tax: 12, enabled: true, expected: undefined },
  ] as const)('returns invoice $expected for $kind with tax $tax and profile tax $enabled',
    async ({ kind, tax, enabled, expected }) => {
      mockTables({ ...orderRow, tax_amount: tax }, { ...profileRow, tax_enabled: enabled });
      const res = await getOrderForPrint(ORDER_ID, kind);
      expect(res.success).toBe(true);
      expect(res.data?.invoiceNo).toBe(expected);
      expect(db.rpc).toHaveBeenCalledTimes(expected ? 1 : 0);
    },
  );

  it('refuses to print a tax bill when allocation fails', async () => {
    mockTables(orderRow, profileRow);
    db.rpc.mockResolvedValue({ data: null, error: { message: 'allocation failed' } });
    expect(await getOrderForPrint(ORDER_ID)).toEqual({
      success: false, error: 'Failed to allocate invoice number',
    });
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
    mockTables(orderRow, profileRow, null, TENANT, { message: 'boom' });
    const res = await getOrderForPrint(ORDER_ID);
    expect(res.success).toBe(true);
    expect(res.data?.pickupCode).toBeUndefined();
  });
});
