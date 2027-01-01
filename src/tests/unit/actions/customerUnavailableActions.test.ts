import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  verifyRiderToken: vi.fn(),
  verifyAdminSession: vi.fn(),
  requireRiderMembership: vi.fn(),
  tenantRpc: vi.fn(),
  tenantDb: vi.fn(),
  rateLimit: vi.fn(),
  revalidatePath: vi.fn(),
  afterFn: vi.fn(),
  runOutbox: vi.fn(),
  from: vi.fn(),
  rpc: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  verifyAdminSession: mocks.verifyAdminSession,
  verifyRiderToken: mocks.verifyRiderToken,
  verifyRiderSession: vi.fn(),
  signRiderSession: vi.fn(),
  refreshRiderToken: vi.fn(),
  requireRiderMembership: mocks.requireRiderMembership,
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: { from: mocks.from, rpc: mocks.rpc },
}));

vi.mock('@/lib/tenantDb', () => ({
  tenantDb: mocks.tenantDb,
}));

vi.mock('@/lib/validation', () => ({
  isValidUUID: (id: string) =>
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id),
  isValidLatLng: vi.fn(() => true),
  getRestoCoordinates: vi.fn(() => ({ lat: 24.79, lng: 85.01 })),
}));

vi.mock('@/lib/rateLimit', () => ({ rateLimit: mocks.rateLimit }));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('next/headers', () => ({
  cookies: vi.fn(async () => ({ get: vi.fn(), set: vi.fn() })),
  headers: vi.fn(async () => ({ get: () => '127.0.0.1' })),
}));
vi.mock('next/server', () => ({ after: mocks.afterFn }));
vi.mock('@/lib/logger', () => ({
  logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock('@/lib/whatsappOutbox', () => ({
  runWhatsAppOutbox: mocks.runOutbox,
}));

const RIDER = '00000000-0000-0000-0000-000000000001';
const ORDER = '10000000-0000-0000-0000-000000000001';
const TENANT = '11111111-1111-4111-8111-111111111111';

describe('#214 rider customer-unavailable actions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.verifyRiderToken.mockResolvedValue({ success: true, session: { id: RIDER, tenantId: TENANT } });
    mocks.verifyAdminSession.mockResolvedValue({ success: false });
    mocks.requireRiderMembership.mockResolvedValue({
      success: true,
      membership: { id: 'm1', restaurantId: TENANT },
    });
    mocks.tenantDb.mockReturnValue({ rpc: mocks.tenantRpc });
    mocks.rateLimit.mockReturnValue({ allowed: true, remaining: 9 });
    mocks.afterFn.mockImplementation(() => undefined);
  });

  it('rejects invalid UUIDs before touching the database', { timeout: 20000 }, async () => {
    const { recordCustomerArrival } = await import('@/app/actions/riderActions.server');
    const res = await recordCustomerArrival('tok', 'not-a-uuid', RIDER);
    expect(res.success).toBe(false);
    expect(res.error).toContain('Invalid order');
    expect(mocks.tenantRpc).not.toHaveBeenCalled();
  });

  it('rejects a rider session that does not match the riderId', async () => {
    mocks.verifyRiderToken.mockResolvedValue({
      success: true,
      session: { id: '20000000-0000-4000-8000-000000000002' },
    });
    const { recordCustomerArrival } = await import('@/app/actions/riderActions.server');
    const res = await recordCustomerArrival('tok', ORDER, RIDER);
    expect(res.success).toBe(false);
    expect(mocks.tenantRpc).not.toHaveBeenCalled();
  });

  it('records arrival through the tenant-scoped RPC without JS location blocking', async () => {
    mocks.tenantRpc.mockResolvedValue({
      data: [
        {
          result: 'ok',
          reason: null,
          arrival_at: '2027-01-01T10:00:00.000Z',
          arrival_lat: 12.9,
          arrival_lng: 77.6,
        },
      ],
      error: null,
    });
    const { recordCustomerArrival } = await import('@/app/actions/riderActions.server');
    const res = await recordCustomerArrival('tok', ORDER, RIDER);
    expect(mocks.tenantDb).toHaveBeenCalledWith(TENANT);
    expect(mocks.tenantRpc).toHaveBeenCalledWith('record_customer_arrival', {
      p_order_id: ORDER,
      p_rider_id: RIDER,
    });
    expect(res).toEqual({
      success: true,
      data: {
        arrivalAt: '2027-01-01T10:00:00.000Z',
        arrivalLat: 12.9,
        arrivalLng: 77.6,
      },
    });
  });

  it('maps a DB arrival refusal to readable copy and reason', async () => {
    mocks.tenantRpc.mockResolvedValue({
      data: [{ result: 'refused', reason: 'outside_tolerance' }],
      error: null,
    });
    const { recordCustomerArrival } = await import('@/app/actions/riderActions.server');
    const res = await recordCustomerArrival('tok', ORDER, RIDER);
    expect(res.success).toBe(false);
    expect(res.reason).toBe('outside_tolerance');
    expect(res.error).toBe('You are not at the customer location yet');
  });

  it('records call attempts and returns the authoritative attempt count', async () => {
    mocks.tenantRpc.mockResolvedValue({
      data: [
        {
          result: 'recorded',
          attempt_id: '30000000-0000-4000-8000-000000000003',
          sequence: 2,
          attempted_at: '2027-01-01T10:02:00.000Z',
          attempt_count: 2,
        },
      ],
      error: null,
    });
    const { recordCustomerCallAttempt } = await import('@/app/actions/riderActions.server');
    const res = await recordCustomerCallAttempt('tok', ORDER, RIDER);
    expect(mocks.tenantRpc).toHaveBeenCalledWith('record_customer_call_attempt', {
      p_order_id: ORDER,
      p_rider_id: RIDER,
    });
    expect(res).toEqual({
      success: true,
      data: {
        attemptId: '30000000-0000-4000-8000-000000000003',
        sequence: 2,
        attemptedAt: '2027-01-01T10:02:00.000Z',
        attemptCount: 2,
      },
    });
  });

  it('rate-limits call attempts per order and per rider before the RPC', async () => {
    mocks.rateLimit.mockReturnValueOnce({ allowed: true, remaining: 1 }).mockReturnValueOnce({
      allowed: false,
      remaining: 0,
    });
    const { recordCustomerCallAttempt } = await import('@/app/actions/riderActions.server');
    const res = await recordCustomerCallAttempt('tok', ORDER, RIDER);
    expect(res.success).toBe(false);
    expect(res.error).toBe('Too many attempts. Try again shortly.');
    expect(mocks.tenantRpc).not.toHaveBeenCalled();
  });

  it('starts the wait and kicks outbox dispatch via after() only when newly started', async () => {
    mocks.tenantRpc.mockResolvedValue({
      data: [
        {
          result: 'started',
          reason: null,
          case_id: '40000000-0000-4000-8000-000000000004',
          status: 'active',
          outcome: null,
          wait_started_at: '2027-01-01T10:05:00.000Z',
          wait_expires_at: '2027-01-01T10:12:00.000Z',
          declared_at: null,
          resolved_at: null,
          alert_status: 'pending',
        },
      ],
      error: null,
    });
    const { startCustomerUnavailableWait } = await import('@/app/actions/riderActions.server');
    const res = await startCustomerUnavailableWait('tok', ORDER, RIDER);
    expect(res.success).toBe(true);
    expect(res.data?.alertState).toBe('queued');
    expect(res.data?.existing).toBe(false);
    expect(mocks.afterFn).toHaveBeenCalledTimes(1);
  });

  it('does not kick outbox dispatch for an idempotent existing wait', async () => {
    mocks.tenantRpc.mockResolvedValue({
      data: [
        {
          result: 'existing',
          case_id: '40000000-0000-4000-8000-000000000004',
          status: 'active',
          wait_started_at: '2027-01-01T10:05:00.000Z',
          wait_expires_at: '2027-01-01T10:12:00.000Z',
          alert_status: 'sent',
        },
      ],
      error: null,
    });
    const { startCustomerUnavailableWait } = await import('@/app/actions/riderActions.server');
    const res = await startCustomerUnavailableWait('tok', ORDER, RIDER);
    expect(res.success).toBe(true);
    expect(res.data?.existing).toBe(true);
    expect(res.data?.alertState).toBe('sent');
    expect(mocks.afterFn).not.toHaveBeenCalled();
  });

  it('does not fail the start response when the after() worker kick rejects', async () => {
    mocks.tenantRpc.mockResolvedValue({
      data: [
        {
          result: 'started',
          case_id: '40000000-0000-4000-8000-000000000004',
          status: 'active',
          wait_started_at: '2027-01-01T10:05:00.000Z',
          wait_expires_at: '2027-01-01T10:12:00.000Z',
          alert_status: 'pending',
        },
      ],
      error: null,
    });
    let captured: (() => Promise<void>) | null = null;
    mocks.afterFn.mockImplementation((cb: () => Promise<void>) => {
      captured = cb;
    });
    mocks.runOutbox.mockRejectedValue(new Error('worker down'));
    const { startCustomerUnavailableWait } = await import('@/app/actions/riderActions.server');
    const res = await startCustomerUnavailableWait('tok', ORDER, RIDER);
    expect(res.success).toBe(true);
    expect(captured).not.toBeNull();
    await expect(captured!()).resolves.toBeUndefined();
  });

  it('maps wait-start preconditions from the RPC', async () => {
    mocks.tenantRpc.mockResolvedValue({
      data: [{ result: 'refused', reason: 'arrival_required' }],
      error: null,
    });
    const { startCustomerUnavailableWait } = await import('@/app/actions/riderActions.server');
    const res = await startCustomerUnavailableWait('tok', ORDER, RIDER);
    expect(res.success).toBe(false);
    expect(res.reason).toBe('arrival_required');
    expect(res.error).toBe('Record arrival before starting the wait');
    expect(mocks.afterFn).not.toHaveBeenCalled();
  });

  it('turns an RPC error into a safe user error', async () => {
    mocks.tenantRpc.mockResolvedValue({ data: null, error: { message: 'boom' } });
    const { recordCustomerCallAttempt } = await import('@/app/actions/riderActions.server');
    const res = await recordCustomerCallAttempt('tok', ORDER, RIDER);
    expect(res.success).toBe(false);
    expect(res.error).toBe('Could not record call attempt. Please try again.');
  });
});
