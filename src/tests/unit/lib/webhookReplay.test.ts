import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  mockFrom: vi.fn(),
  claimWebhookEvent: vi.fn(),
  finalizeWebhookEvent: vi.fn(async () => true),
  processRazorpayEvent: vi.fn(),
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: { from: mocks.mockFrom },
}));

vi.mock('@/lib/webhookEventLedger', () => ({
  claimWebhookEvent: mocks.claimWebhookEvent,
  finalizeWebhookEvent: mocks.finalizeWebhookEvent,
}));

vi.mock('@/lib/webhookHandlers', () => ({
  processRazorpayEvent: mocks.processRazorpayEvent,
}));

import { replayStaleWebhookEvents } from '@/lib/webhookReplay';

const TENANT_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const TENANT_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

type Row = { restaurant_id: string | null; event_id: string; event_type: string; payload: unknown };

function mockQueryChain(rows: Row[]) {
  const limit = vi.fn().mockResolvedValue({ data: rows, error: null });
  const order = vi.fn().mockReturnValue({ limit });
  const not = vi.fn().mockReturnValue({ order });
  const lt2 = vi.fn().mockReturnValue({ not });
  const lt1 = vi.fn().mockReturnValue({ lt: lt2 });
  const inChain = vi.fn().mockReturnValue({ lt: lt1 });
  const select = vi.fn().mockReturnValue({ in: inChain });
  mocks.mockFrom.mockReturnValue({ select });
  return { select, inChain, lt1, lt2, not, order, limit };
}

describe('replayStaleWebhookEvents', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('WEB-014: reclaims each stale event with its own tenant before replay', async () => {
    const payload = { event: 'payment.failed', payload: { payment: { entity: { id: 'p1', order_id: 'rzp_1' } } } };
    mockQueryChain([{ restaurant_id: TENANT_A, event_id: 'evt_1', event_type: 'payment.failed', payload }]);
    mocks.claimWebhookEvent.mockResolvedValue('reclaim');
    mocks.processRazorpayEvent.mockResolvedValue({ status: 200 });

    const summary = await replayStaleWebhookEvents();

    expect(mocks.claimWebhookEvent).toHaveBeenCalledWith(TENANT_A, 'evt_1', 'payment.failed', payload);
    expect(mocks.processRazorpayEvent).toHaveBeenCalledWith(payload, { expectedTenantId: TENANT_A });
    expect(mocks.finalizeWebhookEvent).toHaveBeenCalledWith(TENANT_A, 'evt_1', 'processed');
    expect(summary).toEqual({ replayed: 1, ok: 1, failed: 0 });
  });

  it('WEB-014: skips events another worker already claimed', async () => {
    mockQueryChain([
      {
        restaurant_id: TENANT_A,
        event_id: 'evt_1',
        event_type: 'payment.failed',
        payload: { event: 'payment.failed' },
      },
    ]);
    mocks.claimWebhookEvent.mockResolvedValue('in_flight');

    const summary = await replayStaleWebhookEvents();

    expect(mocks.processRazorpayEvent).not.toHaveBeenCalled();
    expect(mocks.finalizeWebhookEvent).not.toHaveBeenCalled();
    expect(summary).toEqual({ replayed: 0, ok: 0, failed: 0 });
  });

  it('WEB-014: records failed replays with a reason', async () => {
    mockQueryChain([
      {
        restaurant_id: TENANT_A,
        event_id: 'evt_1',
        event_type: 'payment.failed',
        payload: { event: 'payment.failed' },
      },
    ]);
    mocks.claimWebhookEvent.mockResolvedValue('reclaim');
    mocks.processRazorpayEvent.mockResolvedValue({ status: 500 });

    const summary = await replayStaleWebhookEvents();

    expect(mocks.finalizeWebhookEvent).toHaveBeenCalledWith(
      TENANT_A,
      'evt_1',
      'failed',
      expect.stringContaining('500')
    );
    expect(summary).toEqual({ replayed: 1, ok: 0, failed: 1 });
  });

  it('replays the same provider event id independently for each tenant (V3.9)', async () => {
    const payload = {
      event: 'payment.failed',
      payload: { payment: { entity: { id: 'p_shared', order_id: 'rzp_shared' } } },
    };
    mockQueryChain([
      { restaurant_id: TENANT_A, event_id: 'evt_shared', event_type: 'payment.failed', payload },
      { restaurant_id: TENANT_B, event_id: 'evt_shared', event_type: 'payment.failed', payload },
    ]);
    mocks.claimWebhookEvent.mockResolvedValue('reclaim');
    mocks.processRazorpayEvent.mockResolvedValue({ status: 200 });

    const summary = await replayStaleWebhookEvents();

    expect(mocks.claimWebhookEvent.mock.calls.map((c) => c[0])).toEqual([TENANT_A, TENANT_B]);
    expect(mocks.processRazorpayEvent.mock.calls.map((c) => c[1])).toEqual([
      { expectedTenantId: TENANT_A },
      { expectedTenantId: TENANT_B },
    ]);
    expect(summary).toEqual({ replayed: 2, ok: 2, failed: 0 });
  });

  it('tenant-scoped replay skips other tenants rows without claiming or mutating', async () => {
    const payloadB = {
      event: 'payment.failed',
      payload: { payment: { entity: { id: 'p_b', order_id: 'rzp_b' } } },
    };
    mockQueryChain([
      { restaurant_id: TENANT_A, event_id: 'evt_a', event_type: 'payment.failed', payload: payloadB },
      { restaurant_id: TENANT_B, event_id: 'evt_b', event_type: 'payment.failed', payload: payloadB },
    ]);
    mocks.claimWebhookEvent.mockResolvedValue('reclaim');
    mocks.processRazorpayEvent.mockResolvedValue({ status: 200 });

    const summary = await replayStaleWebhookEvents({ restaurantId: TENANT_A });

    expect(mocks.claimWebhookEvent).toHaveBeenCalledTimes(1);
    expect(mocks.claimWebhookEvent).toHaveBeenCalledWith(
      TENANT_A,
      'evt_a',
      'payment.failed',
      payloadB
    );
    expect(mocks.claimWebhookEvent).not.toHaveBeenCalledWith(
      TENANT_B,
      expect.anything(),
      expect.anything(),
      expect.anything()
    );
    expect(mocks.processRazorpayEvent).toHaveBeenCalledTimes(1);
    expect(summary).toEqual({ replayed: 1, ok: 1, failed: 0 });
  });

  it('skips a legacy row with no restaurant_id', async () => {
    mockQueryChain([
      {
        restaurant_id: null,
        event_id: 'evt_legacy',
        event_type: 'payment.failed',
        payload: { event: 'payment.failed' },
      },
    ]);

    const summary = await replayStaleWebhookEvents();

    expect(mocks.claimWebhookEvent).not.toHaveBeenCalled();
    expect(summary).toEqual({ replayed: 0, ok: 0, failed: 0 });
  });
});
