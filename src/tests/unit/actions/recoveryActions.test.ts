import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const TENANT_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

const mocks = vi.hoisted(() => ({
  select: vi.fn(),
  rpc: vi.fn(),
  tenantDb: vi.fn(),
  resolveOrderTenant: vi.fn(),
  sendWhatsAppOtp: vi.fn(),
  signCustomerSession: vi.fn(),
  headers: vi.fn(),
  cookies: vi.fn(),
  cookieSet: vi.fn(),
  loggerLog: vi.fn(),
  loggerWarn: vi.fn(),
  loggerError: vi.fn(),
}));

vi.mock('@/lib/tenantDb', () => ({
  tenantDb: mocks.tenantDb,
}));

vi.mock('@/lib/requestTenant', () => ({
  resolveOrderTenant: mocks.resolveOrderTenant,
  resolveReadTenant: vi.fn(async () => ({ ok: true, tenantId: 'tenant-1', source: 'path' })),
}));

vi.mock('@/lib/whatsapp', () => ({
  sendWhatsAppOtp: mocks.sendWhatsAppOtp,
}));

vi.mock('@/lib/auth', () => ({
  signCustomerSession: mocks.signCustomerSession,
}));

vi.mock('next/headers', () => ({
  headers: mocks.headers,
  cookies: mocks.cookies,
}));

vi.mock('@/lib/logger', () => ({
  logger: {
    log: mocks.loggerLog,
    warn: mocks.loggerWarn,
    error: mocks.loggerError,
  },
}));

import { requestRecoveryOtp, verifyRecoveryOtp } from '@/app/actions/recoveryActions';
import { hashRecoveryOtp } from '@/lib/recoveryOtp';

const TEST_SECRET = 'test-recovery-otp-secret-32-chars!!';

const ENV_KEYS = [
  'RECOVERY_OTP_ENABLED',
  'RECOVERY_OTP_SECRET',
  'RECOVERY_PHONE_COUNTRY_CODE',
  'RECOVERY_OTP_TTL_SECONDS',
  'RECOVERY_OTP_MAX_ATTEMPTS',
  'RECOVERY_SESSION_TTL_SECONDS',
  'RECOVERY_LOOKBACK_ORDERS',
  'RECOVERY_LOOKBACK_DAYS',
  'TRUST_PROXY',
] as const;

describe('requestRecoveryOtp', () => {
  const savedEnv: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};

  beforeEach(() => {
    vi.clearAllMocks();
    for (const key of ENV_KEYS) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
    process.env.RECOVERY_OTP_ENABLED = 'true';
    process.env.RECOVERY_OTP_SECRET = TEST_SECRET;
    process.env.TRUST_PROXY = '1';

    mocks.headers.mockResolvedValue(new Headers({ 'x-real-ip': '203.0.113.10' }));
    mocks.cookies.mockResolvedValue({ set: mocks.cookieSet, get: vi.fn() });
    mocks.tenantDb.mockReturnValue({ rpc: mocks.rpc, select: mocks.select });
    mocks.resolveOrderTenant.mockResolvedValue({ tenantId: TENANT_ID, source: 'path' });
    mocks.rpc.mockResolvedValue({ data: 'ok', error: null });
    mocks.sendWhatsAppOtp.mockResolvedValue({ status: 'sent', messageId: 'wamid.test-1' });
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      if (savedEnv[key] !== undefined) {
        process.env[key] = savedEnv[key];
      } else {
        delete process.env[key];
      }
    }
  });

  it('returns unavailable when RECOVERY_OTP_ENABLED is unset or false without touching DB or WhatsApp', async () => {
    delete process.env.RECOVERY_OTP_ENABLED;
    const resUnset = await requestRecoveryOtp('9123456789');
    expect(resUnset).toEqual({ success: false, error: 'Recovery is unavailable' });

    process.env.RECOVERY_OTP_ENABLED = 'false';
    const resFalse = await requestRecoveryOtp('9123456789');
    expect(resFalse).toEqual({ success: false, error: 'Recovery is unavailable' });

    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.sendWhatsAppOtp).not.toHaveBeenCalled();
    expect(mocks.select).not.toHaveBeenCalled();
  });

  it('fails closed when the request tenant cannot be resolved, without touching DB or WhatsApp', async () => {
    mocks.resolveOrderTenant.mockResolvedValueOnce(null);
    expect(await requestRecoveryOtp('9123456789')).toEqual({
      success: false,
      error: 'Recovery is unavailable',
    });

    mocks.resolveOrderTenant.mockRejectedValueOnce(new Error('unknown restaurant'));
    expect(await requestRecoveryOtp('9123456789')).toEqual({
      success: false,
      error: 'Recovery is unavailable',
    });

    expect(mocks.tenantDb).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.sendWhatsAppOtp).not.toHaveBeenCalled();
  });

  it('returns Invalid phone for malformed phone numbers without touching DB or WhatsApp', async () => {
    for (const bad of ['', '12345', 'not-a-phone', '+449123456789']) {
      const res = await requestRecoveryOtp(bad);
      expect(res).toEqual({ success: false, error: 'Invalid phone' });
    }
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.sendWhatsAppOtp).not.toHaveBeenCalled();
    expect(mocks.select).not.toHaveBeenCalled();
  });

  it('issues hashed OTP, sends WhatsApp OTP, never queries orders, and never mints session/cookie', async () => {
    const res = await requestRecoveryOtp('+91 91234-56789');

    expect(res).toEqual({ success: true });
    expect(Object.keys(res)).toEqual(['success']);

    expect(mocks.tenantDb).toHaveBeenCalledWith(TENANT_ID);
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
    const [rpcName, rpcArgs] = mocks.rpc.mock.calls[0] as [string, Record<string, unknown>];
    expect(rpcName).toBe('issue_recovery_otp');
    expect(rpcArgs).toMatchObject({
      p_id: expect.stringMatching(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
      ),
      p_phone_local: '9123456789',
      p_phone_e164: '+919123456789',
      p_code_hash: expect.stringMatching(/^[0-9a-f]{64}$/),
      p_request_ip: '203.0.113.10',
      p_ttl_seconds: 300,
      p_max_attempts: 3,
    });

    expect(mocks.sendWhatsAppOtp).toHaveBeenCalledTimes(1);
    const [sentE164, sentCode] = mocks.sendWhatsAppOtp.mock.calls[0] as [string, string];
    expect(sentE164).toBe('+919123456789');
    expect(sentCode).toMatch(/^\d{6}$/);
    expect(rpcArgs.p_code_hash).not.toBe(sentCode);
    expect(rpcArgs.p_code_hash).toBe(
      hashRecoveryOtp(rpcArgs.p_id as string, '9123456789', sentCode)
    );

    expect(mocks.select).not.toHaveBeenCalled();
    expect(mocks.signCustomerSession).not.toHaveBeenCalled();
    expect(mocks.cookieSet).not.toHaveBeenCalled();
  });

  it('returns generic rate-limit error for phone_rate_limited and ip_rate_limited without sending WhatsApp', async () => {
    for (const status of ['phone_rate_limited', 'ip_rate_limited']) {
      mocks.rpc.mockResolvedValueOnce({ data: status, error: null });
      const res = await requestRecoveryOtp('9123456789');
      expect(res).toEqual({ success: false, error: 'Too many attempts. Try again later.' });
    }
    expect(mocks.sendWhatsAppOtp).not.toHaveBeenCalled();
    expect(mocks.select).not.toHaveBeenCalled();
    expect(mocks.signCustomerSession).not.toHaveBeenCalled();
    expect(mocks.cookieSet).not.toHaveBeenCalled();
  });

  it('returns generic error on DB RPC failure without sending WhatsApp', async () => {
    mocks.rpc.mockResolvedValueOnce({
      data: null,
      error: { message: 'db error for 9123456789' },
    });

    const res = await requestRecoveryOtp('9123456789');
    expect(res).toEqual({
      success: false,
      error: "Couldn't send a WhatsApp code. Try again or call the restaurant.",
    });
    expect(mocks.sendWhatsAppOtp).not.toHaveBeenCalled();
    expect(mocks.select).not.toHaveBeenCalled();
  });

  it('returns generic error on WhatsApp terminal or retryable failure, leaves row unconsumed, and mints no session', async () => {
    mocks.sendWhatsAppOtp.mockResolvedValueOnce({
      status: 'terminal',
      error: 'Invalid template',
      statusCode: 400,
    });
    const resTerminal = await requestRecoveryOtp('9123456789');
    expect(resTerminal).toEqual({
      success: false,
      error: "Couldn't send a WhatsApp code. Try again or call the restaurant.",
    });

    mocks.sendWhatsAppOtp.mockResolvedValueOnce({
      status: 'retryable',
      error: 'Rate limited',
      statusCode: 429,
    });
    const resRetryable = await requestRecoveryOtp('9123456789');
    expect(resRetryable).toEqual({
      success: false,
      error: "Couldn't send a WhatsApp code. Try again or call the restaurant.",
    });

    expect(mocks.rpc).toHaveBeenCalledTimes(2);
    expect(mocks.rpc.mock.calls.every((call) => call[0] === 'issue_recovery_otp')).toBe(true);
    expect(mocks.select).not.toHaveBeenCalled();
    expect(mocks.signCustomerSession).not.toHaveBeenCalled();
    expect(mocks.cookieSet).not.toHaveBeenCalled();
  });

  it('falls back to unknown IP when headers() throws outside a request scope', async () => {
    mocks.headers.mockRejectedValueOnce(new Error('headers outside request'));

    const res = await requestRecoveryOtp('9123456789');
    expect(res).toEqual({ success: true });
    expect(mocks.rpc).toHaveBeenCalledWith(
      'issue_recovery_otp',
      expect.objectContaining({ p_request_ip: 'unknown' })
    );
  });

  it('never logs phone, OTP code, or hash on success or failure', async () => {
    const phoneInput = '+91 91234-56789';
    await requestRecoveryOtp(phoneInput);

    mocks.rpc.mockResolvedValueOnce({ data: 'phone_rate_limited', error: null });
    await requestRecoveryOtp(phoneInput);

    mocks.rpc.mockResolvedValueOnce({
      data: null,
      error: { message: 'failed for +919123456789' },
    });
    await requestRecoveryOtp(phoneInput);

    mocks.sendWhatsAppOtp.mockResolvedValueOnce({
      status: 'terminal',
      error: 'send failed for +919123456789',
      statusCode: 400,
    });
    await requestRecoveryOtp(phoneInput);

    expect(mocks.loggerError).toHaveBeenCalledTimes(2);

    const allLogged = JSON.stringify([
      ...mocks.loggerLog.mock.calls,
      ...mocks.loggerWarn.mock.calls,
      ...mocks.loggerError.mock.calls,
    ]);

    expect(allLogged).not.toContain('9123456789');
    expect(allLogged).not.toContain('+919123456789');
    expect(allLogged).not.toContain(phoneInput);

    for (const [, rpcArgs] of mocks.rpc.mock.calls as Array<[string, Record<string, unknown>]>) {
      expect(allLogged).not.toContain(String(rpcArgs.p_code_hash));
    }
    for (const [, sentCode] of mocks.sendWhatsAppOtp.mock.calls as Array<[string, string]>) {
      expect(allLogged).not.toContain(sentCode);
    }
  });
});

interface MockOrderQueryChain {
  select: ReturnType<typeof vi.fn>;
  eq: ReturnType<typeof vi.fn>;
  gte: ReturnType<typeof vi.fn>;
  order: ReturnType<typeof vi.fn>;
  limit: ReturnType<typeof vi.fn>;
}

function setupOrdersQueryMock(result: { data: unknown; error: unknown }): MockOrderQueryChain {
  const limit = vi.fn().mockResolvedValue(result);
  const order = vi.fn().mockReturnValue({ limit });
  const gte = vi.fn().mockReturnValue({ order });
  const eq = vi.fn().mockReturnValue({ gte });
  mocks.select.mockReturnValue({ eq });
  return { select: mocks.select, eq, gte, order, limit };
}

describe('verifyRecoveryOtp', () => {
  const savedEnv: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};
  const OTP_ID = '11111111-2222-4333-8444-555555555555';
  const PHONE_LOCAL = '9123456789';
  const VALID_CODE = '482910';

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-02T12:00:00.000Z'));

    for (const key of ENV_KEYS) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
    process.env.RECOVERY_OTP_ENABLED = 'true';
    process.env.RECOVERY_OTP_SECRET = TEST_SECRET;

    mocks.cookies.mockResolvedValue({ set: mocks.cookieSet, get: vi.fn() });
    mocks.signCustomerSession.mockResolvedValue('signed-recovery-jwt');
  });

  afterEach(() => {
    vi.useRealTimers();
    for (const key of ENV_KEYS) {
      if (savedEnv[key] !== undefined) {
        process.env[key] = savedEnv[key];
      } else {
        delete process.env[key];
      }
    }
  });

  function makePendingRow(overrides: Partial<{
    id: string;
    code_hash: string;
    attempts: number;
    max_attempts: number;
    expires_at: string;
  }> = {}) {
    return {
      id: OTP_ID,
      code_hash: hashRecoveryOtp(OTP_ID, PHONE_LOCAL, VALID_CODE),
      attempts: 0,
      max_attempts: 3,
      expires_at: '2026-12-02T12:05:00.000Z',
      ...overrides,
    };
  }

  it('returns unavailable when RECOVERY_OTP_ENABLED is unset or false without DB or cookie calls', async () => {
    delete process.env.RECOVERY_OTP_ENABLED;
    expect(await verifyRecoveryOtp(PHONE_LOCAL, VALID_CODE)).toEqual({
      success: false,
      error: 'Recovery is unavailable',
    });

    process.env.RECOVERY_OTP_ENABLED = 'false';
    expect(await verifyRecoveryOtp(PHONE_LOCAL, VALID_CODE)).toEqual({
      success: false,
      error: 'Recovery is unavailable',
    });

    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.select).not.toHaveBeenCalled();
    expect(mocks.signCustomerSession).not.toHaveBeenCalled();
    expect(mocks.cookieSet).not.toHaveBeenCalled();
  });

  it('fails closed when the request tenant cannot be resolved, without RPC or orders query', async () => {
    mocks.resolveOrderTenant.mockResolvedValueOnce(null);
    expect(await verifyRecoveryOtp(PHONE_LOCAL, VALID_CODE)).toEqual({
      success: false,
      error: 'Invalid or expired code.',
    });

    mocks.resolveOrderTenant.mockRejectedValueOnce(new Error('unknown restaurant'));
    expect(await verifyRecoveryOtp(PHONE_LOCAL, VALID_CODE)).toEqual({
      success: false,
      error: 'Invalid or expired code.',
    });

    expect(mocks.tenantDb).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.select).not.toHaveBeenCalled();
  });

  it('returns generic error for invalid phone or non-6-digit code without RPC or orders query', async () => {
    for (const badPhone of ['', '12345', 'not-a-phone', '+449123456789']) {
      expect(await verifyRecoveryOtp(badPhone, VALID_CODE)).toEqual({
        success: false,
        error: 'Invalid or expired code.',
      });
    }

    for (const badCode of ['', '12345', '1234567', '12ab56', '      ']) {
      expect(await verifyRecoveryOtp(PHONE_LOCAL, badCode)).toEqual({
        success: false,
        error: 'Invalid or expired code.',
      });
    }

    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.select).not.toHaveBeenCalled();
    expect(mocks.signCustomerSession).not.toHaveBeenCalled();
    expect(mocks.cookieSet).not.toHaveBeenCalled();
  });

  it('returns generic error when no pending OTP row exists or get_pending_recovery_otp errors, without querying orders', async () => {
    mocks.rpc.mockResolvedValueOnce({ data: [], error: null });
    expect(await verifyRecoveryOtp(PHONE_LOCAL, VALID_CODE)).toEqual({
      success: false,
      error: 'Invalid or expired code.',
    });

    mocks.rpc.mockResolvedValueOnce({ data: null, error: null });
    expect(await verifyRecoveryOtp(PHONE_LOCAL, VALID_CODE)).toEqual({
      success: false,
      error: 'Invalid or expired code.',
    });

    mocks.rpc.mockResolvedValueOnce({
      data: null,
      error: { message: 'db failure for 9123456789' },
    });
    expect(await verifyRecoveryOtp(PHONE_LOCAL, VALID_CODE)).toEqual({
      success: false,
      error: 'Invalid or expired code.',
    });

    expect(mocks.rpc).toHaveBeenCalledTimes(3);
    expect(mocks.rpc.mock.calls.every((call) => call[0] === 'get_pending_recovery_otp')).toBe(true);
    expect(mocks.select).not.toHaveBeenCalled();
    expect(mocks.signCustomerSession).not.toHaveBeenCalled();
    expect(mocks.cookieSet).not.toHaveBeenCalled();
  });

  it('returns generic error when pending OTP is expired without recording failure, consuming, or querying orders', async () => {
    mocks.rpc.mockResolvedValueOnce({
      data: [makePendingRow({ expires_at: '2026-12-02T11:59:59.000Z' })],
      error: null,
    });

    const res = await verifyRecoveryOtp(PHONE_LOCAL, VALID_CODE);
    expect(res).toEqual({ success: false, error: 'Invalid or expired code.' });

    expect(mocks.rpc).toHaveBeenCalledTimes(1);
    expect(mocks.rpc).toHaveBeenCalledWith('get_pending_recovery_otp', {
      p_phone_local: PHONE_LOCAL,
    });
    expect(mocks.select).not.toHaveBeenCalled();
    expect(mocks.signCustomerSession).not.toHaveBeenCalled();
    expect(mocks.cookieSet).not.toHaveBeenCalled();
  });

  it('returns generic error when max attempts reached without consuming or querying orders', async () => {
    mocks.rpc.mockResolvedValueOnce({
      data: [makePendingRow({ attempts: 3, max_attempts: 3 })],
      error: null,
    });

    const res = await verifyRecoveryOtp(PHONE_LOCAL, VALID_CODE);
    expect(res).toEqual({ success: false, error: 'Invalid or expired code.' });

    expect(mocks.rpc).toHaveBeenCalledTimes(1);
    expect(mocks.rpc).toHaveBeenCalledWith('get_pending_recovery_otp', {
      p_phone_local: PHONE_LOCAL,
    });
    expect(mocks.select).not.toHaveBeenCalled();
    expect(mocks.signCustomerSession).not.toHaveBeenCalled();
    expect(mocks.cookieSet).not.toHaveBeenCalled();
  });

  it('records failure on wrong code, does not consume or query orders, and returns generic error', async () => {
    mocks.rpc
      .mockResolvedValueOnce({ data: [makePendingRow()], error: null })
      .mockResolvedValueOnce({ data: null, error: null });

    const res = await verifyRecoveryOtp(PHONE_LOCAL, '000000');
    expect(res).toEqual({ success: false, error: 'Invalid or expired code.' });

    expect(mocks.rpc).toHaveBeenCalledTimes(2);
    expect(mocks.rpc).toHaveBeenNthCalledWith(1, 'get_pending_recovery_otp', {
      p_phone_local: PHONE_LOCAL,
    });
    expect(mocks.rpc).toHaveBeenNthCalledWith(2, 'record_recovery_otp_failure', {
      p_id: OTP_ID,
    });
    expect(mocks.select).not.toHaveBeenCalled();
    expect(mocks.signCustomerSession).not.toHaveBeenCalled();
    expect(mocks.cookieSet).not.toHaveBeenCalled();
  });

  it('returns generic error when consume_recovery_otp returns false (race/replay) without querying orders or minting session', async () => {
    mocks.rpc
      .mockResolvedValueOnce({ data: [makePendingRow()], error: null })
      .mockResolvedValueOnce({ data: false, error: null });

    const res = await verifyRecoveryOtp(PHONE_LOCAL, VALID_CODE);
    expect(res).toEqual({ success: false, error: 'Invalid or expired code.' });

    expect(mocks.rpc).toHaveBeenCalledTimes(2);
    expect(mocks.rpc).toHaveBeenNthCalledWith(2, 'consume_recovery_otp', {
      p_id: OTP_ID,
    });
    expect(mocks.select).not.toHaveBeenCalled();
    expect(mocks.signCustomerSession).not.toHaveBeenCalled();
    expect(mocks.cookieSet).not.toHaveBeenCalled();
  });

  it('returns Unable to load orders right now when orders query errors after consume and mints no session', async () => {
    mocks.rpc
      .mockResolvedValueOnce({ data: [makePendingRow()], error: null })
      .mockResolvedValueOnce({ data: true, error: null });
    setupOrdersQueryMock({
      data: null,
      error: { message: 'orders timeout for 9123456789' },
    });

    const res = await verifyRecoveryOtp(PHONE_LOCAL, VALID_CODE);
    expect(res).toEqual({ success: false, error: 'Unable to load orders right now.' });

    expect(mocks.signCustomerSession).not.toHaveBeenCalled();
    expect(mocks.cookieSet).not.toHaveBeenCalled();
  });

  it('consumes OTP, queries phone-scoped orders, returns empty array and mints no session when 0 orders found', async () => {
    mocks.rpc
      .mockResolvedValueOnce({ data: [makePendingRow()], error: null })
      .mockResolvedValueOnce({ data: true, error: null });
    const chain = setupOrdersQueryMock({ data: [], error: null });

    const res = await verifyRecoveryOtp('+91 91234-56789', ` ${VALID_CODE} `);
    expect(res).toEqual({ success: true, data: [] });

    expect(mocks.rpc).toHaveBeenCalledTimes(2);
    expect(mocks.rpc).toHaveBeenNthCalledWith(1, 'get_pending_recovery_otp', {
      p_phone_local: PHONE_LOCAL,
    });
    expect(mocks.rpc).toHaveBeenNthCalledWith(2, 'consume_recovery_otp', {
      p_id: OTP_ID,
    });

    expect(mocks.select).toHaveBeenCalledWith(
      'orders',
      'id, friendly_id, order_status, total_amount, created_at, items'
    );
    expect(chain.eq).toHaveBeenCalledWith('customer_phone', PHONE_LOCAL);
    expect(chain.gte).toHaveBeenCalledWith('created_at', '2026-11-02T12:00:00.000Z');
    expect(chain.order).toHaveBeenCalledWith('created_at', { ascending: false });
    expect(chain.limit).toHaveBeenCalledWith(20);

    expect(mocks.signCustomerSession).not.toHaveBeenCalled();
    expect(mocks.cookieSet).not.toHaveBeenCalled();
  });

  it('consumes OTP, returns OrderSummary[], signs phone-verified 30m session, and sets HttpOnly cookie when orders exist', async () => {
    mocks.rpc
      .mockResolvedValueOnce({ data: [makePendingRow()], error: null })
      .mockResolvedValueOnce({ data: true, error: null });

    const dbRows = [
      {
        id: 'order-uuid-2',
        friendly_id: 'ORD-002',
        order_status: 'preparing',
        total_amount: 450,
        created_at: '2026-12-02T11:30:00.000Z',
        items: JSON.stringify([{ name: 'Paneer Bowl', quantity: 1, price: 450 }]),
      },
      {
        id: 'order-uuid-1',
        friendly_id: 'ORD-001',
        order_status: 'delivered',
        total_amount: 320,
        created_at: '2026-11-28T18:00:00.000Z',
        items: [{ name: 'Masala Chai', quantity: 2, price: 160 }],
      },
    ];
    const chain = setupOrdersQueryMock({ data: dbRows, error: null });

    const res = await verifyRecoveryOtp('+91 91234-56789', VALID_CODE);
    expect(res).toEqual({
      success: true,
      data: [
        {
          id: 'order-uuid-2',
          friendly_id: 'ORD-002',
          order_status: 'preparing',
          total_amount: 450,
          created_at: '2026-12-02T11:30:00.000Z',
          items: [{ name: 'Paneer Bowl', quantity: 1, price: 450 }],
        },
        {
          id: 'order-uuid-1',
          friendly_id: 'ORD-001',
          order_status: 'delivered',
          total_amount: 320,
          created_at: '2026-11-28T18:00:00.000Z',
          items: [{ name: 'Masala Chai', quantity: 2, price: 160 }],
        },
      ],
    });

    expect(mocks.rpc).toHaveBeenCalledTimes(2);
    expect(mocks.rpc).toHaveBeenNthCalledWith(1, 'get_pending_recovery_otp', {
      p_phone_local: PHONE_LOCAL,
    });
    expect(mocks.rpc).toHaveBeenNthCalledWith(2, 'consume_recovery_otp', {
      p_id: OTP_ID,
    });

    expect(chain.select).toHaveBeenCalledWith(
      'orders',
      'id, friendly_id, order_status, total_amount, created_at, items'
    );
    expect(chain.eq).toHaveBeenCalledWith('customer_phone', PHONE_LOCAL);
    expect(chain.gte).toHaveBeenCalledWith('created_at', '2026-11-02T12:00:00.000Z');
    expect(chain.order).toHaveBeenCalledWith('created_at', { ascending: false });
    expect(chain.limit).toHaveBeenCalledWith(20);

    expect(mocks.signCustomerSession).toHaveBeenCalledTimes(1);
    expect(mocks.signCustomerSession).toHaveBeenCalledWith(
      PHONE_LOCAL,
      ['order-uuid-2', 'order-uuid-1'],
      true,
      1800,
      // S4-05: recovery binds the session to the path tenant.
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
    );
    expect(mocks.cookieSet).toHaveBeenCalledTimes(1);
    expect(mocks.cookieSet).toHaveBeenCalledWith('customer_session', 'signed-recovery-jwt', {
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      maxAge: 1800,
      path: '/',
    });
  });

  it('never logs phone, OTP code, or hash in any verification branch', async () => {
    const phoneInput = '+91 91234-56789';
    const pendingHash = hashRecoveryOtp(OTP_ID, PHONE_LOCAL, VALID_CODE);

    // 1. get_pending_recovery_otp RPC error
    mocks.rpc.mockResolvedValueOnce({
      data: null,
      error: { message: `rpc failed for ${phoneInput} code ${VALID_CODE}` },
    });
    await verifyRecoveryOtp(phoneInput, VALID_CODE);

    // 2. Wrong code
    mocks.rpc
      .mockResolvedValueOnce({ data: [makePendingRow({ code_hash: pendingHash })], error: null })
      .mockResolvedValueOnce({ data: null, error: null });
    await verifyRecoveryOtp(phoneInput, '999999');

    // 3. Consume failure
    mocks.rpc
      .mockResolvedValueOnce({ data: [makePendingRow({ code_hash: pendingHash })], error: null })
      .mockResolvedValueOnce({ data: null, error: { message: `consume err ${PHONE_LOCAL}` } });
    await verifyRecoveryOtp(phoneInput, VALID_CODE);

    // 4. Orders query error
    mocks.rpc
      .mockResolvedValueOnce({ data: [makePendingRow({ code_hash: pendingHash })], error: null })
      .mockResolvedValueOnce({ data: true, error: null });
    setupOrdersQueryMock({
      data: null,
      error: { message: `orders err ${PHONE_LOCAL} ${pendingHash}` },
    });
    await verifyRecoveryOtp(phoneInput, VALID_CODE);

    // 5. Success with orders
    mocks.rpc
      .mockResolvedValueOnce({ data: [makePendingRow({ code_hash: pendingHash })], error: null })
      .mockResolvedValueOnce({ data: true, error: null });
    setupOrdersQueryMock({
      data: [
        {
          id: 'order-uuid-1',
          friendly_id: 'ORD-001',
          order_status: 'preparing',
          total_amount: 100,
          created_at: '2026-12-02T11:30:00.000Z',
          items: [],
        },
      ],
      error: null,
    });
    await verifyRecoveryOtp(phoneInput, VALID_CODE);

    expect(mocks.loggerError).toHaveBeenCalledTimes(3);

    const allLogged = JSON.stringify([
      ...mocks.loggerLog.mock.calls,
      ...mocks.loggerWarn.mock.calls,
      ...mocks.loggerError.mock.calls,
    ]);

    expect(allLogged).not.toContain(PHONE_LOCAL);
    expect(allLogged).not.toContain('+919123456789');
    expect(allLogged).not.toContain(phoneInput);
    expect(allLogged).not.toContain(VALID_CODE);
    expect(allLogged).not.toContain('999999');
    expect(allLogged).not.toContain(pendingHash);
  });
});
