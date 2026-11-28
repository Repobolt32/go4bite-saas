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

const TENANT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

interface FakeQuery {
  select: ReturnType<typeof vi.fn>;
  eq: ReturnType<typeof vi.fn>;
  in: ReturnType<typeof vi.fn>;
  update: ReturnType<typeof vi.fn>;
  delete: ReturnType<typeof vi.fn>;
  maybeSingle: ReturnType<typeof vi.fn>;
  then: (resolve: (value: unknown) => unknown, reject?: (err: unknown) => unknown) => Promise<unknown>;
}

/** A Supabase-like chain: every filter returns itself and it is awaitable. */
function q(result: { data?: unknown; error?: unknown }): FakeQuery {
  const chain = {
    select: vi.fn(() => chain),
    eq: vi.fn(() => chain),
    in: vi.fn(() => chain),
    update: vi.fn(() => chain),
    delete: vi.fn(() => chain),
    maybeSingle: vi.fn(async () => result),
    then: (resolve: (value: unknown) => unknown, reject?: (err: unknown) => unknown) =>
      Promise.resolve(result).then(resolve, reject),
  };
  return chain;
}

const RIDER_ID = '715b7303-df37-4d14-a005-fbc5131ddd76';

const NATIVE_SUB: PushSubscriptionRow = {
  id: 'aaaa1111-0000-4000-8000-000000000001',
  rider_id: RIDER_ID,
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
  rider_id: RIDER_ID,
  platform: 'web',
  token: 'https://fcm.googleapis.com/fcm/send/web-endpoint-1',
  p256dh: 'p256dh-key',
  auth: 'auth-key',
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  last_error_at: null,
  error_count: 0,
};

const B_RIDER_ID = 'b0b0b0b0-1111-4222-8333-444444444444';

const MEMBERS_Q = () => q({ data: [{ rider_id: RIDER_ID }], error: null });
const ORDER_Q = () =>
  q({ data: { id: 'o1', payment_method: 'cod', total_amount: 685, distance_km: 3.95 } });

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
    const orderQ = ORDER_Q();
    const subsQ = q({ data: [NATIVE_SUB, WEB_SUB], error: null });
    fromMock.mockImplementation((table: string) => {
      if (table === 'orders') return orderQ as never;
      if (table === 'rider_memberships') return MEMBERS_Q() as never;
      return subsQ as never;
    });

    const fcmRes = vi.fn(async () => ({ ok: true, status: 200 }));
    vi.stubGlobal('fetch', fcmRes);

    await notifyRidersOfOrder(TENANT, 'o1');

    expect(fcmRes).toHaveBeenCalledTimes(1);
    const [url, init] = fcmRes.mock.calls[0] as [string, RequestInit];
    expect(url).toContain('https://fcm.googleapis.com/v1/projects/proj-1/messages:send');
    expect(String(init?.body)).toContain('"token":"fcm-token-abc"');
    expect(sendNotification).toHaveBeenCalledTimes(1);
    const [sub] = sendNotification.mock.calls[0];
    expect(sub.endpoint).toBe(WEB_SUB.token);
    // Only active members of this tenant are targeted.
    expect(subsQ.in).toHaveBeenCalledWith('rider_id', [RIDER_ID]);
    expect(orderQ.eq).toHaveBeenCalledWith('restaurant_id', TENANT);
  });

  it("never selects another tenant's rider subscriptions", async () => {
    const orderQ = ORDER_Q();
    const subsQ = q({ data: [], error: null });
    fromMock.mockImplementation((table: string) => {
      if (table === 'orders') return orderQ as never;
      // Only RIDER_ID holds an active membership in TENANT; B_RIDER_ID belongs
      // to another restaurant.
      if (table === 'rider_memberships') {
        return q({ data: [{ rider_id: RIDER_ID }], error: null }) as never;
      }
      return subsQ as never;
    });

    await notifyRidersOfOrder(TENANT, 'o1');

    expect(subsQ.in).toHaveBeenCalledTimes(1);
    expect(subsQ.in).toHaveBeenCalledWith('rider_id', [RIDER_ID]);
    expect(subsQ.in).not.toHaveBeenCalledWith('rider_id', expect.arrayContaining([B_RIDER_ID]));
  });

  it('returns before reading subscriptions when the tenant has no members', async () => {
    const orderQ = ORDER_Q();
    const subsQ = q({ data: [NATIVE_SUB], error: null });
    fromMock.mockImplementation((table: string) => {
      if (table === 'orders') return orderQ as never;
      if (table === 'rider_memberships') return q({ data: [], error: null }) as never;
      return subsQ as never;
    });

    await notifyRidersOfOrder(TENANT, 'o1');

    expect(subsQ.select).not.toHaveBeenCalled();
    expect(sendNotification).not.toHaveBeenCalled();
  });

  it('deletes a web subscription after a 410 from the push service', async () => {
    const orderQ = ORDER_Q();
    const subsQ = q({ data: [WEB_SUB], error: null });
    const deadQ = q({ error: null });
    fromMock.mockImplementation((table: string) => {
      if (table === 'orders') return orderQ as never;
      if (table === 'rider_memberships') return MEMBERS_Q() as never;
      if (table === 'push_subscriptions') {
        return { select: subsQ.select, delete: deadQ.delete } as never;
      }
      return q({}) as never;
    });
    sendNotification.mockImplementationOnce(async () => {
      throw Object.assign(new Error('gone'), { statusCode: 410 });
    });

    await notifyRidersOfOrder(TENANT, 'o1');

    expect(deadQ.delete).toHaveBeenCalled();
  });

  it('stamps last_error_at on a transient failure instead of throwing', async () => {
    const orderQ = ORDER_Q();
    const errQ = q({ data: { error_count: 0 } });
    const subsQ = q({ data: [WEB_SUB], error: null });
    subsQ.select.mockImplementation((cols?: string) => {
      if (cols === 'error_count') return errQ;
      return subsQ;
    });
    subsQ.update.mockReturnValue(errQ);
    fromMock.mockImplementation((table: string) => {
      if (table === 'orders') return orderQ as never;
      if (table === 'rider_memberships') return MEMBERS_Q() as never;
      if (table === 'push_subscriptions') return subsQ as never;
      return q({}) as never;
    });
    sendNotification.mockImplementationOnce(async () => {
      throw Object.assign(new Error('boom'), { statusCode: 503 });
    });

    await expect(notifyRidersOfOrder(TENANT, 'o1')).resolves.toBeUndefined();
    expect(subsQ.update).toHaveBeenCalled();
  });

  it('is silent when there are no subscriptions and when the order is missing', async () => {
    const missingOrderQ = q({ data: null });
    fromMock.mockImplementation(() => missingOrderQ as never);
    await expect(notifyRidersOfOrder(TENANT, 'missing')).resolves.toBeUndefined();

    const orderQ = ORDER_Q();
    const subsQ = q({ data: [], error: null });
    fromMock.mockImplementation((table: string) => {
      if (table === 'orders') return orderQ as never;
      if (table === 'rider_memberships') return MEMBERS_Q() as never;
      return subsQ as never;
    });
    await expect(notifyRidersOfOrder(TENANT, 'o1')).resolves.toBeUndefined();
    expect(sendNotification).not.toHaveBeenCalled();
  });

  it('never throws when the push fetch rejects', async () => {
    const orderQ = ORDER_Q();
    const subsQ = q({ data: [NATIVE_SUB], error: null });
    const errQ = q({ data: { error_count: 0 } });
    fromMock.mockImplementation((table: string) => {
      if (table === 'orders') return orderQ as never;
      if (table === 'rider_memberships') return MEMBERS_Q() as never;
      if (table === 'push_subscriptions') return subsQ as never;
      return q({}) as never;
    });
    subsQ.select.mockImplementation((cols?: string) => (cols === 'error_count' ? errQ : subsQ));
    subsQ.update.mockReturnValue(errQ);
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('network down'); }));

    await expect(notifyRidersOfOrder(TENANT, 'o1')).resolves.toBeUndefined();
    expect(logger.error).toHaveBeenCalled();
  });
});
