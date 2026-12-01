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

type Row = { event_id: string; event_type: string; payload: unknown };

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

  it('WEB-014: reclaims each stale event before replay so attempts increments', async () => {
    const payload = { event: 'payment.failed', payload: { payment: { entity: { id: 'p1', order_id: 'rzp_1' } } } };
    mockQueryChain([{ event_id: 'evt_1', event_type: 'payment.failed', payload }]);
    mocks.claimWebhookEvent.mockResolvedValue('reclaim');
    mocks.processRazorpayEvent.mockResolvedValue({ status: 200 });

    const summary = await replayStaleWebhookEvents();

    expect(mocks.claimWebhookEvent).toHaveBeenCalledWith('evt_1', 'payment.failed', payload);
    expect(mocks.processRazorpayEvent).toHaveBeenCalledTimes(1);
    expect(mocks.finalizeWebhookEvent).toHaveBeenCalledWith('evt_1', 'processed');
    expect(summary).toEqual({ replayed: 1, ok: 1, failed: 0 });
  });

  it('WEB-014: skips events another worker already claimed', async () => {
    mockQueryChain([{ event_id: 'evt_1', event_type: 'payment.failed', payload: { event: 'payment.failed' } }]);
    mocks.claimWebhookEvent.mockResolvedValue('in_flight');

    const summary = await replayStaleWebhookEvents();

    expect(mocks.processRazorpayEvent).not.toHaveBeenCalled();
    expect(mocks.finalizeWebhookEvent).not.toHaveBeenCalled();
    expect(summary).toEqual({ replayed: 0, ok: 0, failed: 0 });
  });

  it('WEB-014: records failed replays with a reason', async () => {
    mockQueryChain([{ event_id: 'evt_1', event_type: 'payment.failed', payload: { event: 'payment.failed' } }]);
    mocks.claimWebhookEvent.mockResolvedValue('reclaim');
    mocks.processRazorpayEvent.mockResolvedValue({ status: 500 });

    const summary = await replayStaleWebhookEvents();

    expect(mocks.finalizeWebhookEvent).toHaveBeenCalledWith('evt_1', 'failed', expect.stringContaining('500'));
    expect(summary).toEqual({ replayed: 1, ok: 0, failed: 1 });
  });

  it('tenant-scoped replay skips tenant B events without claiming or mutating (V3.9)', async () => {
    const TENANT_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const TENANT_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const payloadB = {
      event: 'payment.failed',
      payload: { payment: { entity: { id: 'p_b', order_id: 'rzp_b' } } },
    };

    const webhookLimit = vi.fn().mockResolvedValue({
      data: [{ event_id: 'evt_b', event_type: 'payment.failed', payload: payloadB }],
      error: null,
    });
    const webhookChain = {
      select: () => ({
        in: () => ({
          lt: () => ({
            lt: () => ({
              not: () => ({
                order: () => ({ limit: webhookLimit }),
              }),
            }),
          }),
        }),
      }),
    };
    const ordersChain = {
      select: () => ({
        eq: () => ({
          maybeSingle: vi.fn().mockResolvedValue({ data: { restaurant_id: TENANT_B }, error: null }),
        }),
      }),
    };

    mocks.mockFrom.mockImplementation((table: string) =>
      table === 'orders' ? ordersChain : webhookChain
    );

    const summary = await replayStaleWebhookEvents({ restaurantId: TENANT_A });

    expect(mocks.claimWebhookEvent).not.toHaveBeenCalled();
    expect(mocks.processRazorpayEvent).not.toHaveBeenCalled();
    expect(summary).toEqual({ replayed: 0, ok: 0, failed: 0 });
  });
});
