import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  verifyRiderToken: vi.fn(),
  verifyAdminSession: vi.fn(),
  requireRiderMembership: vi.fn(),
  tenantRpc: vi.fn(),
  tenantSelect: vi.fn(),
  tenantDb: vi.fn(),
  rateLimit: vi.fn(),
  revalidatePath: vi.fn(),
  afterFn: vi.fn(),
  logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn() },
  storageFrom: vi.fn(),
  upload: vi.fn(),
  remove: vi.fn(),
  createSignedUrl: vi.fn(),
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
vi.mock('@/lib/logger', () => ({ logger: mocks.logger }));
vi.mock('@/lib/whatsappOutbox', () => ({ runWhatsAppOutbox: vi.fn() }));

import {
  getRiderCustomerUnavailableCase,
  getRiderCustomerUnavailableEvidenceUrl,
  uploadCustomerUnavailableEvidence,
} from '@/app/actions/riderActions.server';

const RIDER = '00000000-0000-0000-0000-000000000001';
const OTHER_RIDER = '00000000-0000-0000-0000-000000000002';
const ORDER = '10000000-0000-0000-0000-000000000001';
const OTHER_ORDER = '10000000-0000-0000-0000-000000000002';
const TENANT = '11111111-1111-4111-8111-111111111111';
const OTHER_TENANT = '22222222-2222-4222-8222-222222222222';
const CASE = '40000000-0000-4000-8000-000000000004';
const PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);

let selectQueues: Record<string, Array<{ data: unknown; error: unknown }>> = {};

function makeQuery(result: { data: unknown; error: unknown }) {
  const q: Record<string, unknown> = {};
  const chain = () => q;
  q.eq = vi.fn(chain);
  q.not = vi.fn(chain);
  q.order = vi.fn(chain);
  q.limit = vi.fn(chain);
  q.select = vi.fn(chain);
  q.maybeSingle = vi.fn(async () => result);
  q.then = (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) =>
    Promise.resolve(result).then(resolve, reject);
  return q;
}

function queueSelect(table: string, data: unknown, error: unknown = null) {
  selectQueues[table] = selectQueues[table] ?? [];
  selectQueues[table].push({ data, error });
}

function makeForm(file?: File) {
  const fd = new FormData();
  fd.set('sessionToken', 'tok');
  fd.set('orderId', ORDER);
  fd.set('riderId', RIDER);
  if (file) fd.set('file', file);
  return fd;
}

function makeFile(
  bytes: Uint8Array = PNG_BYTES,
  name = 'call-history.png',
  type = 'image/png',
): File {
  return new File([bytes], name, { type });
}

const ACTIVE_CASE = {
  id: CASE,
  rider_id: RIDER,
  status: 'open',
  declared_at: null,
  wait_expires_at: '2027-01-01T10:12:00.000Z',
};

describe('#216 rider customer-unavailable evidence actions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    selectQueues = {};
    mocks.verifyRiderToken.mockResolvedValue({
      success: true,
      session: { id: RIDER, tenantId: TENANT },
    });
    mocks.verifyAdminSession.mockResolvedValue({ success: false });
    mocks.requireRiderMembership.mockResolvedValue({
      success: true,
      membership: { id: 'm1', restaurantId: TENANT },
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
    mocks.storageFrom.mockReturnValue({
      upload: mocks.upload,
      remove: mocks.remove,
      createSignedUrl: mocks.createSignedUrl,
    });
    mocks.upload.mockResolvedValue({ error: null });
    mocks.remove.mockResolvedValue({ error: null });
    mocks.createSignedUrl.mockResolvedValue({
      data: { signedUrl: 'https://storage.example/signed?token=abc' },
      error: null,
    });
  });

  it('uploads a valid PNG to the tenant-prefixed private path and attaches metadata', async () => {
    queueSelect('order_unreachable_reports', ACTIVE_CASE);
    mocks.tenantRpc.mockResolvedValue({
      data: [{ result: 'attached', reason: null, case_id: CASE }],
      error: null,
    });
    const res = await uploadCustomerUnavailableEvidence(makeForm(makeFile()));
    expect(res).toEqual({ success: true, data: { caseId: CASE } });
    expect(mocks.tenantDb).toHaveBeenCalledWith(TENANT);
    expect(mocks.upload).toHaveBeenCalledTimes(1);
    const [path, buffer, opts] = mocks.upload.mock.calls[0];
    expect(String(path)).toMatch(
      new RegExp(`^${TENANT}/customer-unavailable/${ORDER}/${CASE}/evidence-[0-9a-f-]+\\.png$`),
    );
    expect(Buffer.isBuffer(buffer)).toBe(true);
    expect(Buffer.from(buffer).equals(Buffer.from(PNG_BYTES))).toBe(true);
    expect(opts).toEqual({ contentType: 'image/png', cacheControl: '0', upsert: false });
    expect(mocks.tenantRpc).toHaveBeenCalledWith('attach_customer_unavailable_evidence', {
      p_order_id: ORDER,
      p_rider_id: RIDER,
      p_object_path: path,
      p_content_type: 'image/png',
      p_size: PNG_BYTES.length,
    });
    expect(mocks.remove).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/rider/dashboard');
  });

  it('refuses before uploading when the rider does not own an active case', async () => {

    queueSelect('order_unreachable_reports', null);
    let res = await uploadCustomerUnavailableEvidence(makeForm(makeFile()));
    expect(res.success).toBe(false);
    expect(res.reason).toBe('no_case');
    expect(mocks.upload).not.toHaveBeenCalled();
    expect(mocks.tenantRpc).not.toHaveBeenCalled();

    queueSelect('order_unreachable_reports', { ...ACTIVE_CASE, rider_id: OTHER_RIDER });
    res = await uploadCustomerUnavailableEvidence(makeForm(makeFile()));
    expect(res.success).toBe(false);
    expect(res.reason).toBe('not_assigned');
    expect(mocks.upload).not.toHaveBeenCalled();

    queueSelect('order_unreachable_reports', { ...ACTIVE_CASE, status: 'owner_resolved' });
    res = await uploadCustomerUnavailableEvidence(makeForm(makeFile()));
    expect(res.success).toBe(false);
    expect(res.reason).toBe('case_not_active');
    expect(mocks.upload).not.toHaveBeenCalled();

    queueSelect('order_unreachable_reports', { ...ACTIVE_CASE, declared_at: '2027-01-01T10:12:00.000Z' });
    res = await uploadCustomerUnavailableEvidence(makeForm(makeFile()));
    expect(res.success).toBe(false);
    expect(res.reason).toBe('case_not_active');
    expect(mocks.upload).not.toHaveBeenCalled();
  });

  it('removes the uploaded object when the DB-clock wait has not elapsed', async () => {
    queueSelect('order_unreachable_reports', ACTIVE_CASE);
    mocks.tenantRpc.mockResolvedValue({
      data: [{ result: 'refused', reason: 'wait_not_elapsed', case_id: CASE }],
      error: null,
    });
    const res = await uploadCustomerUnavailableEvidence(makeForm(makeFile()));
    expect(res.success).toBe(false);
    expect(res.reason).toBe('wait_not_elapsed');
    expect(res.error).toMatch(/7-minute/i);
    expect(mocks.upload).toHaveBeenCalledTimes(1);
    const [path] = mocks.upload.mock.calls[0];
    expect(mocks.remove).toHaveBeenCalledWith([path]);
  });

  it('removes the uploaded object on every attach refusal including ownership/status', async () => {
    for (const reason of ['not_assigned', 'order_not_active', 'invalid_path', 'invalid_size']) {
      vi.clearAllMocks();
      mocks.verifyRiderToken.mockResolvedValue({
        success: true,
        session: { id: RIDER, tenantId: TENANT },
      });
      mocks.verifyAdminSession.mockResolvedValue({ success: false });
      mocks.requireRiderMembership.mockResolvedValue({
        success: true,
        membership: { id: 'm1', restaurantId: TENANT },
      });
      mocks.tenantDb.mockImplementation(() => ({
        rpc: mocks.tenantRpc,
        select: mocks.tenantSelect,
      }));
      mocks.storageFrom.mockReturnValue({
        upload: mocks.upload,
        remove: mocks.remove,
        createSignedUrl: mocks.createSignedUrl,
      });
      mocks.upload.mockResolvedValue({ error: null });
      mocks.remove.mockResolvedValue({ error: null });
      selectQueues = {};
      queueSelect('order_unreachable_reports', ACTIVE_CASE);
      mocks.tenantRpc.mockResolvedValue({
        data: [{ result: 'refused', reason, case_id: CASE }],
        error: null,
      });
      const res = await uploadCustomerUnavailableEvidence(makeForm(makeFile()));
      expect(res.success).toBe(false);
      expect(res.reason).toBe(reason);
      expect(mocks.upload).toHaveBeenCalledTimes(1);
      const [path] = mocks.upload.mock.calls[0];
      expect(mocks.remove).toHaveBeenCalledWith([path]);
    }
  });

  it('removes the uploaded object when the attach RPC errors', async () => {
    queueSelect('order_unreachable_reports', ACTIVE_CASE);
    mocks.tenantRpc.mockResolvedValue({ data: null, error: { message: 'boom' } });
    const res = await uploadCustomerUnavailableEvidence(makeForm(makeFile()));
    expect(res.success).toBe(false);
    expect(mocks.upload).toHaveBeenCalledTimes(1);
    const [path] = mocks.upload.mock.calls[0];
    expect(mocks.remove).toHaveBeenCalledWith([path]);
  });

  it('refuses invalid type, extension, size and magic bytes without touching Storage', async () => {
    let res = await uploadCustomerUnavailableEvidence(makeForm());
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/No file/i);

    res = await uploadCustomerUnavailableEvidence(
      makeForm(makeFile(PNG_BYTES, 'call.gif', 'image/png')),
    );
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/extension/i);

    res = await uploadCustomerUnavailableEvidence(
      makeForm(makeFile(PNG_BYTES, 'call.png', 'image/gif')),
    );
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/type/i);

    res = await uploadCustomerUnavailableEvidence(
      makeForm(makeFile(new TextEncoder().encode('not an image'), 'call.png', 'image/png')),
    );
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/content/i);

    const big = new Uint8Array(10 * 1024 * 1024 + 1);
    big.set(PNG_BYTES);
    res = await uploadCustomerUnavailableEvidence(makeForm(makeFile(big, 'big.png', 'image/png')));
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/too large/i);

    expect(mocks.upload).not.toHaveBeenCalled();
    expect(mocks.tenantDb).not.toHaveBeenCalled();
    expect(mocks.tenantRpc).not.toHaveBeenCalled();
    expect(mocks.remove).not.toHaveBeenCalled();
  });

  it('rejects a rider session that does not match the form riderId before any read', async () => {
    mocks.verifyRiderToken.mockResolvedValue({
      success: true,
      session: { id: OTHER_RIDER, tenantId: TENANT },
    });
    const res = await uploadCustomerUnavailableEvidence(makeForm(makeFile()));
    expect(res.success).toBe(false);
    expect(mocks.tenantDb).not.toHaveBeenCalled();
    expect(mocks.upload).not.toHaveBeenCalled();
  });

  it('mints a 60s signed URL for the case rider in the same tenant', async () => {
    queueSelect('order_unreachable_reports', {
      id: CASE,
      order_id: ORDER,
      rider_id: RIDER,
      evidence_object_path: `${TENANT}/customer-unavailable/${ORDER}/${CASE}/evidence-abc.png`,
      evidence_purged_at: null,
    });
    const res = await getRiderCustomerUnavailableEvidenceUrl('tok', ORDER);
    expect(res).toEqual({
      success: true,
      data: { url: 'https://storage.example/signed?token=abc', expiresIn: 60 },
    });
    expect(mocks.tenantDb).toHaveBeenCalledWith(TENANT);
    expect(mocks.createSignedUrl).toHaveBeenCalledWith(
      `${TENANT}/customer-unavailable/${ORDER}/${CASE}/evidence-abc.png`,
      60,
    );
  });

  it('signed URL access matrix: other rider, cross-tenant case, wrong-order path, purged, no case, unauthenticated', async () => {
    const validCase = {
      id: CASE,
      order_id: ORDER,
      rider_id: RIDER,
      evidence_object_path: `${TENANT}/customer-unavailable/${ORDER}/${CASE}/evidence-abc.png`,
      evidence_purged_at: null,
    };

    // Another rider at the same tenant.
    queueSelect('order_unreachable_reports', { ...validCase, rider_id: OTHER_RIDER });
    let res = await getRiderCustomerUnavailableEvidenceUrl('tok', ORDER);
    expect(res.success).toBe(false);
    expect(res.error).toBe('Not authorized');

    // Cross-tenant case object key (tampered DB row) — path prefix mismatch refuses signing.
    queueSelect('order_unreachable_reports', {
      ...validCase,
      evidence_object_path: `${OTHER_TENANT}/customer-unavailable/${ORDER}/${CASE}/evidence-abc.png`,
    });
    res = await getRiderCustomerUnavailableEvidenceUrl('tok', ORDER);
    expect(res.success).toBe(false);
    expect(res.error).toBe('Evidence not available');

    // Wrong order segment in path.
    queueSelect('order_unreachable_reports', {
      ...validCase,
      evidence_object_path: `${TENANT}/customer-unavailable/${OTHER_ORDER}/${CASE}/evidence-abc.png`,
    });
    res = await getRiderCustomerUnavailableEvidenceUrl('tok', ORDER);
    expect(res.success).toBe(false);

    // Purged case.
    queueSelect('order_unreachable_reports', {
      ...validCase,
      evidence_object_path: null,
      evidence_purged_at: '2027-01-09T10:00:00.000Z',
    });
    res = await getRiderCustomerUnavailableEvidenceUrl('tok', ORDER);
    expect(res.success).toBe(false);
    expect(res.error).toBe('Evidence not available');

    // No case (e.g. belongs to another tenant so tenantDb finds nothing).
    queueSelect('order_unreachable_reports', null);
    res = await getRiderCustomerUnavailableEvidenceUrl('tok', ORDER);
    expect(res.success).toBe(false);

    expect(mocks.createSignedUrl).not.toHaveBeenCalled();

    // Unauthenticated session.
    mocks.verifyRiderToken.mockResolvedValue({ success: false, error: 'Unauthorized' });
    res = await getRiderCustomerUnavailableEvidenceUrl('bad', ORDER);
    expect(res.success).toBe(false);
    expect(mocks.tenantDb).toHaveBeenCalledTimes(5);
  });

  it('returns the rider case view with attempts, alert, mapped status and signed evidence only for its rider', async () => {
    queueSelect('order_unreachable_reports', {
      id: CASE,
      order_id: ORDER,
      rider_id: RIDER,
      status: 'open',
      outcome: null,
      wait_started_at: '2027-01-01T10:05:00.000Z',
      wait_expires_at: '2027-01-01T10:12:00.000Z',
      declared_at: null,
      resolved_at: null,
      evidence_object_path: `${TENANT}/customer-unavailable/${ORDER}/${CASE}/evidence-abc.png`,
      evidence_content_type: 'image/png',
      evidence_size_bytes: 123,
      evidence_uploaded_at: '2027-01-01T10:13:00.000Z',
      evidence_purged_at: null,
      dispute_status: 'none',
      dispute_opened_at: null,
      dispute_closed_at: null,
    });
    queueSelect('order_unreachable_call_attempts', [
      { sequence: 1, attempted_at: '2027-01-01T10:01:00.000Z' },
      { sequence: 2, attempted_at: '2027-01-01T10:02:00.000Z' },
    ]);
    queueSelect('whatsapp_outbox', {
      status: 'sent',
      attempts: 1,
      sent_at: '2027-01-01T10:05:05.000Z',
      provider_message_id: 'wamid.1',
      last_error: null,
    });
    const res = await getRiderCustomerUnavailableCase('tok', ORDER);
    expect(res.success).toBe(true);
    expect(res.data?.status).toBe('active');
    expect(res.data?.attempts).toHaveLength(2);
    expect(res.data?.alert.state).toBe('sent');
    expect(res.data?.evidence.available).toBe(true);
    expect(res.data?.evidence.signed_url).toBe('https://storage.example/signed?token=abc');
    expect(res.data?.evidence.signed_url_expires_in).toBe(60);

    // Another rider cannot read the case.
    queueSelect('order_unreachable_reports', {
      id: CASE,
      order_id: ORDER,
      rider_id: OTHER_RIDER,
    });
    const denied = await getRiderCustomerUnavailableCase('tok', ORDER);
    expect(denied.success).toBe(false);
    expect(denied.error).toBe('Not authorized');
  });
});
