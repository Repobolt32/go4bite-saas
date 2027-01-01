import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  verifyAdminSession: vi.fn(),
  tenantRpc: vi.fn(),
  tenantSelect: vi.fn(),
  tenantDb: vi.fn(),
  revalidatePath: vi.fn(),
  createSignedUrl: vi.fn(),
  storageFrom: vi.fn(),
  logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock('@/lib/auth', () => ({
  verifyAdminSession: mocks.verifyAdminSession,
  verifyRiderToken: vi.fn(),
  verifyRiderSession: vi.fn(),
  signRiderSession: vi.fn(),
  refreshRiderToken: vi.fn(),
  requireRiderMembership: vi.fn(),
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: {
    from: vi.fn(),
    rpc: vi.fn(),
    storage: { from: mocks.storageFrom },
  },
}));

vi.mock('@/lib/tenantDb', () => ({
  tenantDb: mocks.tenantDb,
}));

vi.mock('@/lib/validation', () => ({
  isValidUUID: (id: string) =>
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id),
}));

vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('@/lib/logger', () => ({ logger: mocks.logger }));

import {
  closeCustomerUnavailableDispute,
  getCustomerUnavailableCaseReview,
  openCustomerUnavailableDispute,
} from '@/app/actions/customerUnavailableOwnerActions';

const TENANT = '11111111-1111-4111-8111-111111111111';
const OTHER_TENANT = '22222222-2222-4222-8222-222222222222';
const ORDER = '10000000-0000-0000-0000-000000000001';
const CASE = '40000000-0000-4000-8000-000000000004';
const VALID_PATH = `${TENANT}/customer-unavailable/${ORDER}/${CASE}/evidence-abc.png`;

let selectQueues: Record<string, Array<{ data: unknown; error: unknown }>> = {};

function makeQuery(result: { data: unknown; error: unknown }) {
  const q: Record<string, unknown> = {};
  const chain = () => q;
  q.eq = vi.fn(chain);
  q.not = vi.fn(chain);
  q.order = vi.fn(chain);
  q.limit = vi.fn(chain);
  q.maybeSingle = vi.fn(async () => result);
  q.then = (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) =>
    Promise.resolve(result).then(resolve, reject);
  return q;
}

function queueSelect(table: string, data: unknown, error: unknown = null) {
  selectQueues[table] = selectQueues[table] ?? [];
  selectQueues[table].push({ data, error });
}

const ORDER_ROW = {
  id: ORDER,
  payment_method: 'razorpay',
  payment_status: 'refunded',
  refund_status: 'refunded',
  refunded_amount: 150,
  total_amount: 200,
  delivery_fee: 20,
  cancellation_refund_amount: 150,
  cancellation_stage: 3,
  rider_earning: 40,
  rider_base_pay: 40,
  rider_return_pay: 0,
  rider_peak_pay: 0,
  customer_arrival_at: '2027-01-01T10:00:00.000Z',
};

function queueReview(
  overrides: Record<string, unknown> = {},
  attemptRows: unknown[] = [
    { sequence: 1, attempted_at: '2027-01-01T10:01:00.000Z' },
    { sequence: 2, attempted_at: '2027-01-01T10:02:00.000Z' },
  ],
  outbox: unknown = {
    status: 'sent',
    attempts: 1,
    sent_at: '2027-01-01T10:05:05.000Z',
    provider_message_id: 'wamid.1',
    last_error: null,
  },
  returnRow: unknown = { status: 'pending', return_leg_earning: 30, created_at: '2027-01-01T10:12:00.000Z' },
) {
  queueSelect('orders', ORDER_ROW);
  queueSelect('order_unreachable_reports', {
    id: CASE,
    order_id: ORDER,
    status: 'owner_resolved',
    outcome: 'customer_unavailable',
    wait_started_at: '2027-01-01T10:02:00.000Z',
    wait_expires_at: '2027-01-01T10:09:00.000Z',
    declared_at: '2027-01-01T10:10:00.000Z',
    resolved_at: '2027-01-01T10:11:00.000Z',
    evidence_object_path: VALID_PATH,
    evidence_content_type: 'image/png',
    evidence_size_bytes: 1234,
    evidence_uploaded_at: '2027-01-01T10:09:30.000Z',
    evidence_purged_at: null,
    dispute_status: 'none',
    dispute_opened_at: null,
    dispute_closed_at: null,
    ...overrides,
  });
  queueSelect('order_unreachable_call_attempts', attemptRows);
  queueSelect('whatsapp_outbox', outbox);
  queueSelect('order_returns', returnRow);
}

describe('#216 owner customer-unavailable review and dispute actions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    selectQueues = {};
    mocks.verifyAdminSession.mockResolvedValue({
      success: true,
      session: { role: 'admin', accountId: 'acct-1', tenantId: TENANT, memberRole: 'owner' },
    });
    mocks.tenantDb.mockImplementation(() => ({
      rpc: mocks.tenantRpc,
      select: mocks.tenantSelect,
    }));
    mocks.tenantSelect.mockImplementation((table: string) => {
      const queue = selectQueues[table] ?? [];
      const result = queue.shift() ?? { data: null, error: null };
      return makeQuery(result);
    });
    mocks.storageFrom.mockReturnValue({ createSignedUrl: mocks.createSignedUrl });
    mocks.createSignedUrl.mockResolvedValue({
      data: { signedUrl: 'https://storage.example/signed?token=abc' },
      error: null,
    });
  });

  it('returns ordered timeline, attempts, alert, signed evidence, financial outcome and dispute state', async () => {
    queueReview();
    const res = await getCustomerUnavailableCaseReview(ORDER);
    expect(res.success).toBe(true);
    const review = res.data!;
    expect(mocks.tenantDb).toHaveBeenCalledWith(TENANT);
    expect(review.orderId).toBe(ORDER);
    expect(review.caseId).toBe(CASE);
    expect(review.status).toBe('declared');
    expect(review.outcome).toBe('customer_unavailable');
    expect(review.attempts).toHaveLength(2);
    expect(review.alert.state).toBe('sent');
    expect(review.evidence.available).toBe(true);
    expect(review.evidence.signed_url).toBe('https://storage.example/signed?token=abc');
    expect(review.evidence.signed_url_expires_in).toBe(60);
    expect(review.evidence.size).toBe(1234);
    expect(mocks.createSignedUrl).toHaveBeenCalledWith(VALID_PATH, 60);
    expect(review.financial).toMatchObject({
      totalAmount: 200,
      refundAmount: 150,
      paymentMethod: 'razorpay',
      paymentStatus: 'refunded',
      riderEarning: 40,
      riderBasePay: 40,
      riderReturnPay: 0,
      riderPeakPay: 0,
      returnStatus: 'pending',
      returnLegEarning: 30,
    });
    const keys = review.timeline.map((e) => e.key);
    expect(keys).toEqual(
      expect.arrayContaining([
        'arrival',
        'call_attempt_1',
        'call_attempt_2',
        'wait_started',
        'wait_expired',
        'evidence_uploaded',
        'declared',
        'resolved',
      ]),
    );
    expect(keys.indexOf('wait_expired')).toBeLessThan(keys.indexOf('evidence_uploaded'));
    expect(keys.indexOf('evidence_uploaded')).toBeLessThan(keys.indexOf('declared'));
  });

  it('reports queued and not-sent alert states truthfully', async () => {
    queueReview({}, [], { status: 'pending', attempts: 2, sent_at: null, last_error: null });
    let res = await getCustomerUnavailableCaseReview(ORDER);
    expect(res.data?.alert.state).toBe('queued');
    expect(res.data?.alert.attempts).toBe(2);

    queueReview({}, [], { status: 'failed', attempts: 3, last_error: 'bad template' });
    res = await getCustomerUnavailableCaseReview(ORDER);
    expect(res.data?.alert.state).toBe('not_sent');
    expect(res.data?.alert.last_error).toBe('bad template');
  });

  it('shows purged evidence and does not mint a signed URL', async () => {
    queueReview({
      evidence_object_path: null,
      evidence_purged_at: '2027-01-08T10:11:00.000Z',
    });
    const res = await getCustomerUnavailableCaseReview(ORDER);
    expect(res.success).toBe(true);
    expect(res.data?.evidence.available).toBe(false);
    expect(res.data?.evidence.purged).toBe(true);
    expect(res.data?.evidence.signed_url).toBeNull();
    expect(mocks.createSignedUrl).not.toHaveBeenCalled();
    expect(res.data?.timeline.some((e) => e.key === 'evidence_purged')).toBe(true);
  });

  it('refuses to sign a case path that belongs to another tenant or order', async () => {
    queueReview({
      evidence_object_path: `${OTHER_TENANT}/customer-unavailable/${ORDER}/${CASE}/evidence-abc.png`,
    });
    const res = await getCustomerUnavailableCaseReview(ORDER);
    expect(res.success).toBe(true);
    expect(res.data?.evidence.available).toBe(false);
    expect(res.data?.evidence.signed_url).toBeNull();
    expect(mocks.createSignedUrl).not.toHaveBeenCalled();
  });

  it('isolates tenants: an owner at tenant A only queries tenant A and cannot load a missing order', async () => {
    // Simulate the tenant-scoped read for tenant A returning nothing.
    queueSelect('orders', null);
    const res = await getCustomerUnavailableCaseReview(ORDER);
    expect(res.success).toBe(false);
    expect(res.error).toBe('Order not found');
    expect(mocks.tenantDb).toHaveBeenCalledTimes(1);
    expect(mocks.tenantDb).toHaveBeenCalledWith(TENANT);
    expect(mocks.tenantDb).not.toHaveBeenCalledWith(OTHER_TENANT);
    expect(mocks.tenantSelect).toHaveBeenCalledTimes(1);
  });

  it('rejects unauthenticated and invalid-id calls before touching the database', async () => {
    mocks.verifyAdminSession.mockResolvedValue({ success: false, error: 'Unauthorized' });
    let res = await getCustomerUnavailableCaseReview(ORDER);
    expect(res.success).toBe(false);
    expect(res.error).toBe('Unauthorized');
    expect(mocks.tenantDb).not.toHaveBeenCalled();

    mocks.verifyAdminSession.mockResolvedValue({
      success: true,
      session: { role: 'admin', accountId: 'acct-1', tenantId: TENANT, memberRole: 'owner' },
    });
    res = await getCustomerUnavailableCaseReview('not-a-uuid');
    expect(res.success).toBe(false);
    expect(res.error).toContain('Invalid order');
    expect(mocks.tenantDb).not.toHaveBeenCalled();
  });

  it('opens and closes a dispute through the tenant-scoped RPC and revalidates owner views', async () => {
    mocks.tenantRpc.mockResolvedValueOnce({
      data: [
        {
          result: 'opened',
          reason: null,
          case_id: CASE,
          dispute_status: 'open',
          dispute_opened_at: '2027-01-03T10:00:00.000Z',
          dispute_closed_at: null,
        },
      ],
      error: null,
    });
    let res = await openCustomerUnavailableDispute(ORDER);
    expect(res).toEqual({
      success: true,
      data: {
        disputeStatus: 'open',
        disputeOpenedAt: '2027-01-03T10:00:00.000Z',
        disputeClosedAt: null,
      },
    });
    expect(mocks.tenantDb).toHaveBeenCalledWith(TENANT);
    expect(mocks.tenantRpc).toHaveBeenCalledWith('set_customer_unavailable_dispute', {
      p_order_id: ORDER,
      p_open: true,
    });
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/admin/orders');
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/admin/cancelled-orders');

    mocks.tenantRpc.mockResolvedValueOnce({
      data: [
        {
          result: 'closed',
          reason: null,
          case_id: CASE,
          dispute_status: 'closed',
          dispute_opened_at: '2027-01-03T10:00:00.000Z',
          dispute_closed_at: '2027-01-04T10:00:00.000Z',
        },
      ],
      error: null,
    });
    res = await closeCustomerUnavailableDispute(ORDER);
    expect(res).toEqual({
      success: true,
      data: {
        disputeStatus: 'closed',
        disputeOpenedAt: '2027-01-03T10:00:00.000Z',
        disputeClosedAt: '2027-01-04T10:00:00.000Z',
      },
    });
    expect(mocks.tenantRpc).toHaveBeenLastCalledWith('set_customer_unavailable_dispute', {
      p_order_id: ORDER,
      p_open: false,
    });
  });

  it('is idempotent on repeated open and maps close-when-not-open refusal', async () => {
    mocks.tenantRpc.mockResolvedValueOnce({
      data: [
        {
          result: 'existing',
          reason: null,
          case_id: CASE,
          dispute_status: 'open',
          dispute_opened_at: '2027-01-03T10:00:00.000Z',
          dispute_closed_at: null,
        },
      ],
      error: null,
    });
    let res = await openCustomerUnavailableDispute(ORDER);
    expect(res.success).toBe(true);
    expect(res.data?.disputeStatus).toBe('open');

    mocks.tenantRpc.mockResolvedValueOnce({
      data: [
        {
          result: 'refused',
          reason: 'dispute_not_open',
          case_id: CASE,
          dispute_status: 'none',
          dispute_opened_at: null,
          dispute_closed_at: null,
        },
      ],
      error: null,
    });
    res = await closeCustomerUnavailableDispute(ORDER);
    expect(res.success).toBe(false);
    expect(res.reason).toBe('dispute_not_open');
    expect(res.error).toBe('No open dispute to close');
  });

  it('surfaces RPC errors and refusal reasons without revalidating', async () => {
    mocks.tenantRpc.mockResolvedValueOnce({ data: null, error: { message: 'down' } });
    let res = await openCustomerUnavailableDispute(ORDER);
    expect(res.success).toBe(false);
    expect(res.error).toBe('Could not open dispute');
    expect(mocks.revalidatePath).not.toHaveBeenCalled();

    mocks.tenantRpc.mockResolvedValueOnce({
      data: [{ result: 'refused', reason: 'not_found' }],
      error: null,
    });
    res = await openCustomerUnavailableDispute(ORDER);
    expect(res.success).toBe(false);
    expect(res.reason).toBe('not_found');
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });
});
