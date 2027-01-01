import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  restaurantsQuery: {} as Record<string, unknown>,
  storageFrom: vi.fn(),
  remove: vi.fn(),
  tenantRpc: vi.fn(),
  tenantSelect: vi.fn(),
  tenantUpdate: vi.fn(),
  tenantDb: vi.fn(),
  logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: {
    from: mocks.from,
    storage: { from: mocks.storageFrom },
  },
}));

vi.mock('@/lib/tenantDb', () => ({
  tenantDb: mocks.tenantDb,
}));

vi.mock('@/lib/logger', () => ({ logger: mocks.logger }));

import { purgeExpiredCustomerUnavailableEvidence } from '@/lib/customerUnavailableRetention';

const TENANT_A = '11111111-1111-4111-8111-111111111111';
const TENANT_B = '22222222-2222-4222-8222-222222222222';
const ORDER = '10000000-0000-0000-0000-000000000001';
const CASE = '40000000-0000-4000-8000-000000000004';
const PATH_A = `${TENANT_A}/customer-unavailable/${ORDER}/${CASE}/evidence-abc.png`;

let listResponses: Record<string, Array<{ data: unknown; error: unknown }>>;
let updateCalls: Array<{ tenantId: string; table: string; patch: unknown }>;

function makeUpdateBuilder(tenantId: string, table: string, patch: unknown) {
  updateCalls.push({ tenantId, table, patch });
  const q: Record<string, unknown> = {};
  const chain = () => q;
  q.eq = vi.fn(chain);
  q.is = vi.fn(chain);
  q.not = vi.fn(chain);
  q.then = (resolve: (v: unknown) => unknown) =>
    Promise.resolve({ data: null, error: null }).then(resolve);
  return q;
}

describe('#216 customer-unavailable evidence retention', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    listResponses = {};
    updateCalls = [];
    const restaurantsBuilder: Record<string, unknown> = {};
    restaurantsBuilder.select = vi.fn(() => restaurantsBuilder);
    restaurantsBuilder.eq = vi.fn(async () => ({
      data: [{ id: TENANT_A }, { id: TENANT_B }],
      error: null,
    }));
    mocks.from.mockReturnValue(restaurantsBuilder);
    mocks.storageFrom.mockReturnValue({ remove: mocks.remove });
    mocks.remove.mockResolvedValue({ error: null });
    mocks.tenantDb.mockImplementation((tenantId: string) => ({
      rpc: (name: string, args: Record<string, unknown>) => mocks.tenantRpc(tenantId, name, args),
      update: (table: string, patch: unknown) => makeUpdateBuilder(tenantId, table, patch),
      select: mocks.tenantSelect,
    }));
    mocks.tenantRpc.mockImplementation(
      async (tenantId: string, name: string, _args: Record<string, unknown>) => {
        if (name === 'list_expired_customer_unavailable_evidence') {
          const queue = listResponses[tenantId] ?? [];
          return queue.shift() ?? { data: [], error: null };
        }
        if (name === 'mark_customer_unavailable_evidence_purged') {
          return { data: [{ purged: true }], error: null };
        }
        return { data: null, error: null };
      },
    );
  });

  it('enumerates active tenants and lists expired evidence per tenant with the limit', async () => {
    listResponses[TENANT_A] = [
      { data: [{ case_id: CASE, order_id: ORDER, evidence_object_path: PATH_A }], error: null },
    ];
    listResponses[TENANT_B] = [{ data: [], error: null }];
    const summary = await purgeExpiredCustomerUnavailableEvidence(25);
    expect(summary).toEqual({ listed: 1, purged: 1, skipped: 0, failed: 0 });
    expect(mocks.from).toHaveBeenCalledWith('restaurants');
    expect(mocks.tenantRpc).toHaveBeenCalledWith(TENANT_A, 'list_expired_customer_unavailable_evidence', {
      p_limit: 25,
    });
    expect(mocks.tenantRpc).toHaveBeenCalledWith(TENANT_B, 'list_expired_customer_unavailable_evidence', {
      p_limit: 25,
    });
  });

  it('marks the DB reference purged before removing the object', async () => {
    const order: string[] = [];
    listResponses[TENANT_A] = [
      { data: [{ case_id: CASE, order_id: ORDER, evidence_object_path: PATH_A }], error: null },
    ];
    listResponses[TENANT_B] = [{ data: [], error: null }];
    mocks.tenantRpc.mockImplementation(
      async (tenantId: string, name: string, args: Record<string, unknown>) => {
        if (name === 'list_expired_customer_unavailable_evidence') {
          return listResponses[tenantId]!.shift()!;
        }
        if (name === 'mark_customer_unavailable_evidence_purged') {
          order.push('mark');
          expect(tenantId).toBe(TENANT_A);
          expect(args).toEqual({ p_case_id: CASE, p_expected_path: PATH_A });
          return { data: [{ purged: true }], error: null };
        }
        return { data: null, error: null };
      },
    );
    mocks.remove.mockImplementation(async () => {
      order.push('remove');
      return { error: null };
    });

    const summary = await purgeExpiredCustomerUnavailableEvidence();
    expect(summary).toEqual({ listed: 1, purged: 1, skipped: 0, failed: 0 });
    expect(order).toEqual(['mark', 'remove']);
    expect(mocks.storageFrom).toHaveBeenCalledWith('customer-unavailable-evidence');
    expect(mocks.remove).toHaveBeenCalledWith([PATH_A]);
    expect(updateCalls).toHaveLength(0);
  });

  it('skips a row whose path is not prefixed by the current tenant/order/case without touching storage', async () => {
    const foreignPath = `${TENANT_B}/customer-unavailable/${ORDER}/${CASE}/evidence-abc.png`;
    listResponses[TENANT_A] = [
      { data: [{ case_id: CASE, order_id: ORDER, evidence_object_path: foreignPath }], error: null },
    ];
    listResponses[TENANT_B] = [{ data: [], error: null }];
    const summary = await purgeExpiredCustomerUnavailableEvidence();
    expect(summary).toEqual({ listed: 1, purged: 0, skipped: 1, failed: 0 });
    expect(mocks.tenantRpc).not.toHaveBeenCalledWith(
      expect.anything(),
      'mark_customer_unavailable_evidence_purged',
      expect.anything(),
    );
    expect(mocks.remove).not.toHaveBeenCalled();
  });

  it('skips when the guarded mark loses to a dispute opened after listing', async () => {
    listResponses[TENANT_A] = [
      { data: [{ case_id: CASE, order_id: ORDER, evidence_object_path: PATH_A }], error: null },
    ];
    listResponses[TENANT_B] = [{ data: [], error: null }];
    mocks.tenantRpc.mockImplementation(
      async (tenantId: string, name: string, _args: Record<string, unknown>) => {
        if (name === 'list_expired_customer_unavailable_evidence') {
          return listResponses[tenantId]!.shift()!;
        }
        if (name === 'mark_customer_unavailable_evidence_purged') {
          return { data: [{ purged: false }], error: null };
        }
        return { data: null, error: null };
      },
    );
    const summary = await purgeExpiredCustomerUnavailableEvidence();
    expect(summary).toEqual({ listed: 1, purged: 0, skipped: 1, failed: 0 });
    expect(mocks.remove).not.toHaveBeenCalled();
    expect(updateCalls).toHaveLength(0);
  });

  it('restores the DB reference when storage removal fails so the next run can retry', async () => {
    let attempt = 0;
    listResponses[TENANT_A] = [
      { data: [{ case_id: CASE, order_id: ORDER, evidence_object_path: PATH_A }], error: null },
    ];
    listResponses[TENANT_B] = [{ data: [], error: null }];
    mocks.remove.mockResolvedValue({ error: { message: 'storage down', status: 500 } });

    let summary = await purgeExpiredCustomerUnavailableEvidence();
    expect(summary).toEqual({ listed: 1, purged: 0, skipped: 0, failed: 1 });
    expect(updateCalls).toEqual([
      {
        tenantId: TENANT_A,
        table: 'order_unreachable_reports',
        patch: { evidence_object_path: PATH_A, evidence_purged_at: null },
      },
    ]);

    // Next run (idempotent retry) succeeds with the restored reference.
    attempt += 1;
    listResponses[TENANT_A] = [
      { data: [{ case_id: CASE, order_id: ORDER, evidence_object_path: PATH_A }], error: null },
    ];
    mocks.remove.mockResolvedValue({ error: null });
    summary = await purgeExpiredCustomerUnavailableEvidence();
    expect(attempt).toBe(1);
    expect(summary).toEqual({ listed: 1, purged: 1, skipped: 0, failed: 0 });
  });

  it('treats an already-missing storage object as purged and is idempotent on re-run', async () => {
    listResponses[TENANT_A] = [
      { data: [{ case_id: CASE, order_id: ORDER, evidence_object_path: PATH_A }], error: null },
    ];
    listResponses[TENANT_B] = [{ data: [], error: null }];
    mocks.remove.mockResolvedValue({ error: { status: 404, message: 'Object not found' } });
    let summary = await purgeExpiredCustomerUnavailableEvidence();
    expect(summary).toEqual({ listed: 1, purged: 1, skipped: 0, failed: 0 });
    expect(updateCalls).toHaveLength(0);

    // Second run: DB no longer lists the purged case; nothing else is touched.
    vi.clearAllMocks();
    mocks.tenantRpc.mockImplementation(async () => ({ data: [], error: null }));
    mocks.from.mockReturnValue({
      select: vi.fn(function (this: Record<string, unknown>) {
        return this;
      }),
      eq: vi.fn(async () => ({ data: [{ id: TENANT_A }, { id: TENANT_B }], error: null })),
    });
    summary = await purgeExpiredCustomerUnavailableEvidence();
    expect(summary).toEqual({ listed: 0, purged: 0, skipped: 0, failed: 0 });
    expect(mocks.remove).not.toHaveBeenCalled();
  });

  it('isolates tenant failures: one tenant list error does not purge or block another tenant', async () => {
    listResponses[TENANT_A] = [{ data: null, error: { message: 'rpc down' } }];
    listResponses[TENANT_B] = [
      {
        data: [
          {
            case_id: CASE,
            order_id: ORDER,
            evidence_object_path: `${TENANT_B}/customer-unavailable/${ORDER}/${CASE}/evidence-abc.png`,
          },
        ],
        error: null,
      },
    ];
    const summary = await purgeExpiredCustomerUnavailableEvidence();
    expect(summary).toEqual({ listed: 1, purged: 1, skipped: 0, failed: 1 });
    expect(mocks.tenantRpc).not.toHaveBeenCalledWith(
      TENANT_A,
      'mark_customer_unavailable_evidence_purged',
      expect.anything(),
    );
    expect(mocks.remove).toHaveBeenCalledWith([
      `${TENANT_B}/customer-unavailable/${ORDER}/${CASE}/evidence-abc.png`,
    ]);
  });

  it('throws when active tenant enumeration fails', async () => {
    mocks.from.mockReturnValue({
      select: vi.fn(function (this: Record<string, unknown>) {
        return this;
      }),
      eq: vi.fn(async () => ({ data: null, error: { message: 'db down' } })),
    });
    await expect(purgeExpiredCustomerUnavailableEvidence()).rejects.toThrow(/tenant read failed/);
  });
});
