import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('@/lib/supabaseAdmin', () => ({ supabaseAdmin: { from: vi.fn() } }));
vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn(), info: vi.fn() } }));

const sendNotification = vi.fn(async () => undefined);
vi.mock('web-push', () => ({
  default: { sendNotification: (...a: unknown[]) => sendNotification(...(a as [])) },
}));

import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { logger } from '@/lib/logger';
import { notifyRidersOfOrder } from '@/lib/riderPush';
import type { PushSubscriptionRow } from '@/types/push';

const fromMock = vi.mocked(supabaseAdmin.from);

function q(result: { data?: unknown; error?: unknown }) {
  const chain = {
    select: vi.fn(() => chain),
    eq: vi.fn(() => chain),
    update: vi.fn(() => chain),
    delete: vi.fn(() => chain),
    maybeSingle: vi.fn(async () => result),
  };
  return chain;
}

const NATIVE_SUB: PushSubscriptionRow = {
  id: 'aaaa1111-0000-4000-8000-000000000001',
  rider_id: '715b7303-df37-4d14-a005-fbc5131ddd76',
  platform: 'native',
  token: 'fcm-token-abc',
  p256dh: null,
  auth: null,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  last_error_at: null,
  error_count: 0,
};

const WEB_SUB: PushSubscriptionRow = {
  id: 'aaaa1111-0000-4000-8000-000000000002',
  rider_id: '715b7303-df37-4d14-a005-fbc5131ddd76',
  platform: 'web',
  token: 'https://fcm.googleapis.com/fcm/send/web-endpoint-1',
  p256dh: 'p256dh-key',
  auth: 'auth-key',
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  last_error_at: null,
  error_count: 0,
};

beforeEach(() => {
  process.env.FCM_PROJECT_ID = 'proj-1';
  process.env.FCM_CLIENT_EMAIL = 'push@proj-1.iam.gserviceaccount.com';
  process.env.FCM_PRIVATE_KEY = '-----BEGIN PRIVATE KEY-----\nX\n-----END PRIVATE KEY-----';
  process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY = 'B-public';
  process.env.VAPID_PRIVATE_KEY = 'priv';
  fromMock.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('notifyRidersOfOrder', () => {
  it('fans an order out to native and web subscriptions', async () => {
    const orderQ = q({ data: { id: 'o1', payment_method: 'cod', total_amount: 685, distance_km: 3.95 } });
    const subsQ = { select: vi.fn(async () => ({ data: [NATIVE_SUB, WEB_SUB], error: null })) };
    fromMock.mockImplementation((table: string) => (table === 'orders' ? orderQ : subsQ));

    const fcmRes = vi.fn(async () => ({ ok: true, status: 200 }));
    vi.stubGlobal('fetch', fcmRes);

    await notifyRidersOfOrder('o1');

    expect(fcmRes).toHaveBeenCalledTimes(1);
    const [url, init] = fcmRes.mock.calls[0] as [string, RequestInit];
    expect(url).toContain('https://fcm.googleapis.com/v1/projects/proj-1/messages:send');
    expect(String(init?.body)).toContain('"token":"fcm-token-abc"');
    expect(sendNotification).toHaveBeenCalledTimes(1);
    const [sub] = sendNotification.mock.calls[0];
    expect(sub.endpoint).toBe(WEB_SUB.token);
  });

  it('deletes a web subscription after a 410 from the push service', async () => {
    const orderQ = q({ data: { id: 'o1', payment_method: 'cod', total_amount: 685, distance_km: 3.95 } });
    const subsQ = { select: vi.fn(async () => ({ data: [WEB_SUB], error: null })) };
    const deadQ = {
      delete: vi.fn(() => deadQ),
      eq: vi.fn(async () => ({ error: null })),
    };
    fromMock.mockImplementation((table: string) => {
      if (table === 'orders') return orderQ;
      if (table === 'push_subscriptions') return { select: subsQ.select, delete: deadQ.delete } as never;
      return q({});
    });
    sendNotification.mockImplementationOnce(async () => {
      throw Object.assign(new Error('gone'), { statusCode: 410 });
    });

    await notifyRidersOfOrder('o1');

    expect(deadQ.delete).toHaveBeenCalled();
  });

  it('stamps last_error_at on a transient failure instead of throwing', async () => {
    const orderQ = q({ data: { id: 'o1', payment_method: 'cod', total_amount: 685, distance_km: 3.95 } });
    const errQ = q({ data: { error_count: 0 } });
    const subsQ = {
      select: vi.fn((cols?: string) => {
        if (cols === 'error_count') return errQ;
        return Promise.resolve({ data: [WEB_SUB], error: null });
      }),
      update: vi.fn(() => errQ),
      eq: errQ.eq,
    };
    fromMock.mockImplementation((table: string) => {
      if (table === 'orders') return orderQ;
      if (table === 'push_subscriptions') return subsQ as never;
      return q({});
    });
    sendNotification.mockImplementationOnce(async () => {
      throw Object.assign(new Error('boom'), { statusCode: 503 });
    });

    await expect(notifyRidersOfOrder('o1')).resolves.toBeUndefined();
    expect(subsQ.update).toHaveBeenCalled();
  });

  it('is silent when there are no subscriptions and when the order is missing', async () => {
    fromMock.mockImplementation(() => q({ data: null }));
    await expect(notifyRidersOfOrder('missing')).resolves.toBeUndefined();

    const orderQ = q({ data: null });
    const subsQ = { select: vi.fn(async () => ({ data: [], error: null })) };
    fromMock.mockImplementation((table: string) => (table === 'orders' ? orderQ : subsQ));
    await expect(notifyRidersOfOrder('o1')).resolves.toBeUndefined();
    expect(sendNotification).not.toHaveBeenCalled();
  });

  it('never throws when the push fetch rejects', async () => {
    const orderQ = q({ data: { id: 'o1', payment_method: 'cod', total_amount: 685, distance_km: 3.95 } });
    const subsQ = { select: vi.fn(async () => ({ data: [NATIVE_SUB], error: null })) };
    const errQ = q({ data: { error_count: 0 } });
    const updateQ = { update: vi.fn(() => errQ), eq: vi.fn(async () => ({ error: null })) };
    fromMock.mockImplementation((table: string) => {
      if (table === 'orders') return orderQ;
      if (table === 'push_subscriptions') return { select: subsQ.select, update: updateQ.update, eq: errQ.eq } as never;
      return q({});
    });
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('network down'); }));

    await expect(notifyRidersOfOrder('o1')).resolves.toBeUndefined();
    expect(logger.error).toHaveBeenCalled();
  });
});
