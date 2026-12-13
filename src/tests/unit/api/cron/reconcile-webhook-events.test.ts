import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({
  processRazorpayEvent: vi.fn(),
  claimWebhookEvent: vi.fn(async () => 'reclaim'),
  finalizeWebhookEvent: vi.fn(async () => true),
  recordCronHeartbeat: vi.fn(async () => undefined),
  mockFrom: vi.fn(),
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: { from: mocks.mockFrom },
}));

vi.mock('@/lib/webhookHandlers', () => ({
  processRazorpayEvent: mocks.processRazorpayEvent,
}));

vi.mock('@/lib/webhookEventLedger', () => ({
  claimWebhookEvent: mocks.claimWebhookEvent,
  finalizeWebhookEvent: mocks.finalizeWebhookEvent,
}));

vi.mock('@/lib/cronHeartbeat', () => ({
  recordCronHeartbeat: mocks.recordCronHeartbeat,
}));

import { GET } from '@/app/api/cron/reconcile-webhook-events/route';

function req(secret?: string) {
  const headers = new Map<string, string>();
  if (secret !== undefined) headers.set('x-cron-secret', secret);
  return { headers } as unknown as NextRequest;
}

function mockQueryChain(
  rows: Array<{ restaurant_id: string | null; event_id: string; event_type: string; payload: unknown }> | null,
  error: { message: string } | null = null
) {
  const limit = vi.fn().mockResolvedValue({ data: rows, error });
  const order = vi.fn().mockReturnValue({ limit });
  const not = vi.fn().mockReturnValue({ order });
  const lt2 = vi.fn().mockReturnValue({ not });
  const lt1 = vi.fn().mockReturnValue({ lt: lt2 });
  const inChain = vi.fn().mockReturnValue({ lt: lt1 });
  const select = vi.fn().mockReturnValue({ in: inChain });
  mocks.mockFrom.mockReturnValue({ select });
}

describe('cron reconcile-webhook-events', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.CRON_SECRET = 'cron_test_secret';
  });

  it('rejects without the cron secret', async () => {
    const res = await GET(req('wrong'));
    expect(res.status).toBe(401);
    expect(mocks.mockFrom).not.toHaveBeenCalled();
  });

  it('replays stale rows with stored payloads and finalizes them, skipping null payloads', async () => {
    const TENANT_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const rows = [
      {
        restaurant_id: TENANT_A,
        event_id: 'evt_1',
        event_type: 'payment.captured',
        payload: { event: 'payment.captured', payload: { payment: { entity: { id: 'p1' } } } },
      },
      {
        restaurant_id: TENANT_A,
        event_id: 'evt_2',
        event_type: 'payment.failed',
        payload: null,
      },
      {
        restaurant_id: TENANT_A,
        event_id: 'evt_3',
        event_type: 'payment.failed',
        payload: { event: 'payment.failed', payload: { payment: { entity: { id: 'p3' } } } },
      },
    ];
    mockQueryChain(rows);
    mocks.processRazorpayEvent.mockResolvedValue({ status: 200 });

    const res = await GET(req('cron_test_secret'));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.replayed).toBe(2);
    expect(body.ok).toBe(2);
    expect(body.failed).toBe(0);

    expect(mocks.claimWebhookEvent).toHaveBeenCalledWith(TENANT_A, 'evt_1', 'payment.captured', rows[0].payload);
    expect(mocks.claimWebhookEvent).toHaveBeenCalledWith(TENANT_A, 'evt_3', 'payment.failed', rows[2].payload);
    expect(mocks.processRazorpayEvent).toHaveBeenCalledTimes(2);
    expect(mocks.finalizeWebhookEvent).toHaveBeenCalledWith(TENANT_A, 'evt_1', 'processed');
    expect(mocks.finalizeWebhookEvent).toHaveBeenCalledWith(TENANT_A, 'evt_3', 'processed');
    expect(mocks.recordCronHeartbeat).toHaveBeenCalledWith('reconcile-webhook-events', 'ok', {
      replayed: 2,
      ok: 2,
      failed: 0,
    });
  });

  it('records heartbeat error and returns 500 when DB query fails', async () => {
    mockQueryChain(null, { message: 'DB connection failure' });

    const res = await GET(req('cron_test_secret'));
    const body = await res.json();

    expect(res.status).toBe(500);
    expect(body.error).toBe('Internal Server Error');
    expect(mocks.recordCronHeartbeat).toHaveBeenCalledWith(
      'reconcile-webhook-events',
      'error',
      expect.stringContaining('DB connection failure')
    );
  });
});
