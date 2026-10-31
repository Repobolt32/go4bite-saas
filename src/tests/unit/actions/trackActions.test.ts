import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  mockEq: vi.fn(),
  mockSelect: vi.fn(),
  mockLimit: vi.fn(),
  mockOrder: vi.fn(),
  mockSingle: vi.fn(),
  mockUpdate: vi.fn(),
  mockFrom: vi.fn(),
  mockCookies: vi.fn(),
  mockIn: vi.fn(),
  mockHeadersGet: vi.fn(() => null),
  mockCookieSet: vi.fn(),
  mockRateLimit: vi.fn(() => ({ allowed: true, remaining: 9 })),
}));

const authMocks = vi.hoisted(() => ({
  verifyCustomerSession: vi.fn(),
  signCustomerSession: vi.fn(async () => 'test-token'),
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: {
    from: mocks.mockFrom,
  },
}));

vi.mock('@/lib/auth', () => ({
  verifyCustomerSession: authMocks.verifyCustomerSession,
  signCustomerSession: authMocks.signCustomerSession,
}));

vi.mock('@/lib/rateLimit', () => ({
  rateLimit: mocks.mockRateLimit,
}));

vi.mock('next/headers', () => ({
  cookies: () => mocks.mockCookies(),
  headers: () => ({ get: mocks.mockHeadersGet }),
}));

import { getOrdersByPhone, getOrderById, getRecentOrdersForSession, recoverOrdersByPhone } from '@/app/actions/trackActions';

const VALID_UUID = '11111111-1111-1111-1111-111111111111';

describe('trackActions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authMocks.verifyCustomerSession.mockResolvedValue({ success: true, session: { phone: '1234567890', orderIds: ['1', '2', 'order-1', VALID_UUID] } });
    authMocks.signCustomerSession.mockResolvedValue('test-token');
    mocks.mockRateLimit.mockReturnValue({ allowed: true, remaining: 9 });
    mocks.mockCookieSet.mockClear();
    mocks.mockCookies.mockReturnValue({ set: mocks.mockCookieSet, get: vi.fn() });
    mocks.mockHeadersGet.mockReturnValue(null);
    const chain = {
      select: mocks.mockSelect,
      eq: mocks.mockEq,
      in: mocks.mockIn,
      order: mocks.mockOrder,
      limit: mocks.mockLimit,
      single: mocks.mockSingle,
      update: mocks.mockUpdate,
    };
    mocks.mockFrom.mockReturnValue(chain);
    mocks.mockSelect.mockReturnValue(chain);
    mocks.mockUpdate.mockReturnValue(chain);
    mocks.mockIn.mockReturnValue(chain);
    mocks.mockEq.mockReturnValue(chain);
    mocks.mockOrder.mockReturnValue(chain);
    mocks.mockLimit.mockReturnValue(Promise.resolve({ data: [], error: null }));
  });

  describe('getOrdersByPhone', () => {
    it('should return orders sorted with active first', async () => {
      const mockData = [
        { id: '1', friendly_id: 'F001', order_status: 'delivered', total_amount: 200, created_at: '2025-01-01', items: [] },
        { id: '2', friendly_id: 'F002', order_status: 'confirmed', total_amount: 300, created_at: '2025-01-02', items: [] },
      ];
      mocks.mockSelect.mockReturnValue({ eq: () => ({ in: () => ({ order: () => ({ limit: () => Promise.resolve({ data: mockData, error: null }) }) }) }) });

      const result = await getOrdersByPhone('1234567890');
      expect(result).toHaveLength(2);
      expect(result[0].id).toBe('2'); // Active first
    });

    it('should return empty array on error', async () => {
      mocks.mockSelect.mockReturnValue({ eq: () => ({ in: () => ({ order: () => ({ limit: () => Promise.resolve({ data: null, error: { message: 'DB error' } }) }) }) }) });

      const result = await getOrdersByPhone('1234567890');
      expect(result).toEqual([]);
    });

    it('BUG-041: a raw phone number alone is not a credential', async () => {
      authMocks.verifyCustomerSession.mockResolvedValue({ success: false, session: null });

      const result = await getOrdersByPhone('1234567890');
      expect(result).toEqual([]);
      expect(mocks.mockSelect).not.toHaveBeenCalled();
    });

    it('BUG-041: a signed session for a different phone cannot enumerate orders', async () => {
      authMocks.verifyCustomerSession.mockResolvedValue({ success: true, session: { phone: '9999999999', orderIds: ['order-1'], phoneVerified: true } });

      const result = await getOrdersByPhone('1234567890');
      expect(result).toEqual([]);
      expect(mocks.mockSelect).not.toHaveBeenCalled();
    });

    it('BUG-048: returns empty array early when session has no authorized order ids', async () => {
      authMocks.verifyCustomerSession.mockResolvedValue({ success: true, session: { phone: '1234567890', orderIds: [] } });

      const result = await getOrdersByPhone('1234567890');
      expect(result).toEqual([]);
      // No phantom zero-UUID sentinel query is issued at all.
      expect(mocks.mockSelect).not.toHaveBeenCalled();
    });
  });

  describe('getOrderById', () => {
    it('returns the order when the signed customer session includes this order id', async () => {
      const mockData = { id: VALID_UUID, friendly_id: 'F001', order_status: 'created', total_amount: 200, customer_phone: '1234567890', items: '[{"name":"Pizza","quantity":1}]' };
      mocks.mockSelect.mockReturnValue({ eq: () => ({ single: () => Promise.resolve({ data: mockData, error: null }) }) });

      const result = await getOrderById(VALID_UUID);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.order.id).toBe(VALID_UUID);
      }
    });

    it('P2: the order UUID alone is not a credential — no session returns not_found with zero DB access', async () => {
      authMocks.verifyCustomerSession.mockResolvedValue({ success: false, error: 'Unauthorized' });

      const result = await getOrderById(VALID_UUID);
      expect(result).toEqual({ success: false, reason: 'not_found' });
      expect(mocks.mockSelect).not.toHaveBeenCalled();
    });

    it('P2: a session scoped to another order cannot read this order', async () => {
      authMocks.verifyCustomerSession.mockResolvedValue({
        success: true,
        session: { phone: '1234567890', orderIds: ['different-order'], phoneVerified: false },
      });

      const result = await getOrderById(VALID_UUID);
      expect(result).toEqual({ success: false, reason: 'not_found' });
      expect(mocks.mockSelect).not.toHaveBeenCalled();
    });

    it('P2: a phone-verified session for another phone cannot read this order', async () => {
      authMocks.verifyCustomerSession.mockResolvedValue({
        success: true,
        session: { phone: '9999999999', orderIds: [VALID_UUID], phoneVerified: true },
      });
      const mockData = { id: VALID_UUID, order_status: 'created', customer_phone: '1234567890', items: '[]' };
      mocks.mockSelect.mockReturnValue({ eq: () => ({ single: () => Promise.resolve({ data: mockData, error: null }) }) });

      const result = await getOrderById(VALID_UUID);
      expect(result).toEqual({ success: false, reason: 'not_found' });
    });

    it('rejects a non-UUID id as not_found without querying the DB', async () => {
      const result = await getOrderById('order-1');
      expect(result).toEqual({ success: false, reason: 'not_found' });
      expect(mocks.mockSelect).not.toHaveBeenCalled();
    });

    it('maps a missing-row PGRST116 error to not_found', async () => {
      mocks.mockSelect.mockReturnValue({ eq: () => ({ single: () => Promise.resolve({ data: null, error: { code: 'PGRST116', message: 'no rows' } }) }) });

      const result = await getOrderById(VALID_UUID);
      expect(result).toEqual({ success: false, reason: 'not_found' });
    });

    it('surfaces an unexpected DB error as server_error (not a silent null)', async () => {
      mocks.mockSelect.mockReturnValue({ eq: () => ({ single: () => Promise.resolve({ data: null, error: { code: '08006', message: 'connection failure' } }) }) });

      const result = await getOrderById(VALID_UUID);
      expect(result).toEqual({ success: false, reason: 'server_error' });
    });

    it('should not expose internal columns (batch_id, deleted_at, razorpay_payment_id)', async () => {
      const mockData = { id: VALID_UUID, customer_phone: '1234567890', order_status: 'created', total_amount: 200, items: '[]' };
      mocks.mockSelect.mockReturnValue({ eq: () => ({ single: () => Promise.resolve({ data: mockData, error: null }) }) });

      await getOrderById(VALID_UUID);

      // Verify select was called with explicit columns, not '*'
      const selectCall = mocks.mockSelect.mock.calls[0]?.[0];
      expect(selectCall).not.toBe('*');
      expect(selectCall).toContain('id');
      expect(selectCall).not.toContain('batch_id');
      expect(selectCall).not.toContain('deleted_at');
      expect(selectCall).not.toContain('razorpay_payment_id');
    });
  });

  describe('getRecentOrdersForSession', () => {
    it('No session → [], no DB access', async () => {
      authMocks.verifyCustomerSession.mockResolvedValue({ success: false, session: undefined });
      const result = await getRecentOrdersForSession();
      expect(result).toEqual([]);
      expect(mocks.mockFrom).not.toHaveBeenCalled();
      expect(mocks.mockSelect).not.toHaveBeenCalled();
    });

    it('Session with empty orderIds → [], select not called', async () => {
      authMocks.verifyCustomerSession.mockResolvedValue({ success: true, session: { phone: '', orderIds: [], phoneVerified: false } });
      const result = await getRecentOrdersForSession();
      expect(result).toEqual([]);
      expect(mocks.mockSelect).not.toHaveBeenCalled();
      expect(mocks.mockFrom).not.toHaveBeenCalled();
    });

    it('Scopes .in(\'id\', orderIds) to the signed ids and .limit(10)', async () => {
      const orderIds = ['a1', 'b2', 'c3'];
      authMocks.verifyCustomerSession.mockResolvedValue({ success: true, session: { phone: '', orderIds, phoneVerified: false } });
      const mockData = orderIds.map((id) => ({ id, friendly_id: `F-${id}`, order_status: 'delivered', total_amount: 100, created_at: '2025-01-01T00:00:00Z', items: [] }));
      let capturedInArgs: unknown[] | null = null;
      let capturedLimit: number | null = null;
      let capturedSelectArg: string | null = null;
      const limitSpy = vi.fn((n: number) => {
        capturedLimit = n;
        return Promise.resolve({ data: mockData, error: null });
      });
      const inSpy = vi.fn((col: string, vals: unknown) => {
        capturedInArgs = [col, vals];
        return { order: () => ({ limit: limitSpy }) };
      });
      const selectSpy = vi.fn((cols: string) => {
        capturedSelectArg = cols;
        return { in: inSpy };
      });
      mocks.mockFrom.mockReturnValue({ select: selectSpy });
      const result = await getRecentOrdersForSession();
      expect(result).toHaveLength(3);
      expect(capturedInArgs).toEqual(['id', orderIds]);
      expect(capturedLimit).toBe(10);
      expect(capturedSelectArg).toBe('id, friendly_id, order_status, total_amount, created_at, items');
    });

    it('Active-first ordering preserves created_at order within each category', async () => {
      authMocks.verifyCustomerSession.mockResolvedValue({ success: true, session: { phone: '', orderIds: ['1', '2', '3', '4'], phoneVerified: false } });
      const mockData = [
        { id: '1', friendly_id: 'F1', order_status: 'delivered', total_amount: 100, created_at: '2025-01-04T00:00:00Z', items: [] },
        { id: '2', friendly_id: 'F2', order_status: 'confirmed', total_amount: 200, created_at: '2025-01-03T00:00:00Z', items: [] },
        { id: '3', friendly_id: 'F3', order_status: 'preparing', total_amount: 300, created_at: '2025-01-02T00:00:00Z', items: [] },
        { id: '4', friendly_id: 'F4', order_status: 'delivered', total_amount: 400, created_at: '2025-01-01T00:00:00Z', items: [] },
      ];
      mocks.mockFrom.mockReturnValue({
        select: () => ({
          in: () => ({
            order: () => ({
              limit: () => Promise.resolve({ data: mockData, error: null }),
            }),
          }),
        }),
      });
      const result = await getRecentOrdersForSession();
      expect(result.map((r) => r.id)).toEqual(['2', '3', '1', '4']);
    });
  });

  describe('recoverOrdersByPhone', () => {
    it('Invalid phone → { success: false, error: \'Invalid phone\' }, no query', async () => {
      const result = await recoverOrdersByPhone('123');
      expect(result).toEqual({ success: false, error: 'Invalid phone' });
      expect(mocks.mockFrom).not.toHaveBeenCalled();
      expect(mocks.mockRateLimit).not.toHaveBeenCalled();
    });

    it('IP bucket blocked → { success: false, error: \'Too many attempts. Try again in a minute.\' }, no query', async () => {
      mocks.mockRateLimit.mockImplementation((key: string) => {
        if (String(key).startsWith('track_recover_ip_')) return { allowed: false, remaining: 0 };
        return { allowed: true, remaining: 9 };
      });
      const result = await recoverOrdersByPhone('9876543210');
      expect(result).toEqual({ success: false, error: 'Too many attempts. Try again in a minute.' });
      expect(mocks.mockFrom).not.toHaveBeenCalled();
      expect(mocks.mockRateLimit).toHaveBeenCalledTimes(2);
      expect(mocks.mockRateLimit).toHaveBeenCalledWith(expect.stringContaining('track_recover_ip_'), 5);
      expect(mocks.mockRateLimit).toHaveBeenCalledWith(expect.stringContaining('track_recover_phone_'), 3);
    });

    it('Phone bucket blocked (4th call / mocked allowed: false) → same error, no query', async () => {
      mocks.mockRateLimit.mockImplementation((key: string) => {
        if (String(key).startsWith('track_recover_phone_')) return { allowed: false, remaining: 0 };
        return { allowed: true, remaining: 9 };
      });
      const result = await recoverOrdersByPhone('9876543210');
      expect(result).toEqual({ success: false, error: 'Too many attempts. Try again in a minute.' });
      expect(mocks.mockFrom).not.toHaveBeenCalled();
      expect(mocks.mockRateLimit).toHaveBeenCalledTimes(2);
      expect(mocks.mockRateLimit).toHaveBeenCalledWith(expect.stringContaining('track_recover_ip_'), 5);
      expect(mocks.mockRateLimit).toHaveBeenCalledWith(expect.stringContaining('track_recover_phone_'), 3);
    });

    it('Found → signCustomerSession called with (\'\', recoveredIds, false); cookies().set called; response active-first', async () => {
      const mockData = [
        { id: 'id-delivered', friendly_id: 'F1', order_status: 'delivered', total_amount: 100, created_at: '2025-01-01T00:00:00Z', items: [] },
        { id: 'id-confirmed', friendly_id: 'F2', order_status: 'confirmed', total_amount: 200, created_at: '2025-01-02T00:00:00Z', items: [] },
      ];
      let capturedSelect: string | null = null;
      let capturedEq: unknown[] | null = null;
      let capturedLimit: number | null = null;
      mocks.mockFrom.mockImplementation(() => ({
        select: (cols: string) => {
          capturedSelect = cols;
          return {
            eq: (col: string, val: unknown) => {
              capturedEq = [col, val];
              return {
                order: () => ({
                  limit: (n: number) => {
                    capturedLimit = n;
                    return Promise.resolve({ data: mockData, error: null });
                  },
                }),
              };
            },
          };
        },
      }));
      const result = await recoverOrdersByPhone('9876543210');
      expect(result.success).toBe(true);
      expect(result.data).toBeDefined();
      expect(result.data!.map((r) => r.id)).toEqual(['id-confirmed', 'id-delivered']);
      expect(capturedSelect).toBe('id, friendly_id, order_status, total_amount, created_at, items');
      expect(capturedEq).toEqual(['customer_phone', '9876543210']);
      expect(capturedLimit).toBe(5);
      const recoveredIds = result.data!.map((r) => r.id);
      expect(authMocks.signCustomerSession).toHaveBeenCalledWith('', recoveredIds, false);
      expect(mocks.mockCookieSet).toHaveBeenCalledWith('customer_session', 'test-token', {
        httpOnly: true,
        secure: true,
        sameSite: 'lax',
        maxAge: 604800,
        path: '/',
      });
    });

    it('Unknown phone → { success: true, data: [] }, no cookie write', async () => {
      mocks.mockFrom.mockReturnValue({
        select: () => ({
          eq: () => ({
            order: () => ({
              limit: () => Promise.resolve({ data: [], error: null }),
            }),
          }),
        }),
      });
      const result = await recoverOrdersByPhone('9876543210');
      expect(result).toEqual({ success: true, data: [] });
      expect(authMocks.signCustomerSession).not.toHaveBeenCalled();
      expect(mocks.mockCookieSet).not.toHaveBeenCalled();
    });

    it('Response objects contain no customer_phone / customer_name / delivery_address / rider_phone keys', async () => {
      const mockData = [
        { id: 'id-1', friendly_id: 'F1', order_status: 'confirmed', total_amount: 100, created_at: '2025-01-02T00:00:00Z', items: [{ name: 'Pizza', quantity: 1 }] },
      ];
      let capturedSelect: string | null = null;
      mocks.mockFrom.mockImplementation(() => ({
        select: (cols: string) => {
          capturedSelect = cols;
          return {
            eq: () => ({
              order: () => ({
                limit: () => Promise.resolve({ data: mockData, error: null }),
              }),
            }),
          };
        },
      }));
      const result = await recoverOrdersByPhone('9876543210');
      expect(result.success).toBe(true);
      const keys = Object.keys(result.data![0]);
      expect(keys).not.toContain('customer_phone');
      expect(keys).not.toContain('customer_name');
      expect(keys).not.toContain('delivery_address');
      expect(keys).not.toContain('rider_phone');
      expect(capturedSelect).toBe('id, friendly_id, order_status, total_amount, created_at, items');
      expect(capturedSelect).not.toContain('customer_phone');
      expect(capturedSelect).not.toContain('customer_name');
      expect(capturedSelect).not.toContain('delivery_address');
      expect(capturedSelect).not.toContain('rider_phone');
    });
  });
});
