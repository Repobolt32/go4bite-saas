import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('@/lib/supabaseAdmin', () => ({ supabaseAdmin: { from: vi.fn() } }));
vi.mock('@/lib/logger', () => ({ logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));

const afterMock = vi.fn();
vi.mock('next/server', () => ({
  after: (...a: unknown[]) => afterMock(...(a as [])),
}));

const sendNotification = vi.fn(async () => undefined);
vi.mock('web-push', () => ({
  default: { sendNotification: (...a: unknown[]) => sendNotification(...(a as [])) },
}));

import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { logger } from '@/lib/logger';
import { notifyRidersOfOrder, scheduleRiderOrderPush } from '@/lib/riderPush';
import type { PushSubscriptionRow } from '@/types/push';

const fromMock = vi.mocked(supabaseAdmin.from);

const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const RIDER_A = '715b7303-df37-4d14-a005-fbc5131ddd76';
const RIDER_B = '715b7303-df37-4d14-a005-fbc5131ddd77';

function orderQuery(result: { data?: unknown; error?: unknown }) {
  const chain = {
    select: vi.fn(() => chain),
    eq: vi.fn(() => chain),
    maybeSingle: vi.fn(async () => result),
  };
  return chain;
}

/** tenantDb(...).select('rider_memberships').eq(...).eq(...) */
function membershipQuery(rows: unknown[]) {
  const eq = vi.fn(() => chain);
  const chain: Record<string, unknown> = { eq };
  chain.then = (resolve: (v: unknown) => void) => resolve({ data: rows, error: null });
  return { select: vi.fn(() => chain), eq };
}

interface PushTableOptions {
  subs?: PushSubscriptionRow[];
  selectError?: unknown;
  deleteError?: unknown;
  updateError?: unknown;
}

function pushTable(options: PushTableOptions = {}) {
  return {
    select: vi.fn((cols?: string) => {
      if (cols === 'error_count') {
        return { eq: () => ({ maybeSingle: async () => ({ data: { error_count: 0 }, error: null }) }) };
      }
      return {
        in: vi.fn(async (column: string, values: string[]) => ({
          data:
            column === 'rider_id'
              ? (options.subs ?? []).filter((sub) => values.includes(sub.rider_id))
              : (options.subs ?? []),
          error: options.selectError ?? null,
        })),
      };
    }),
    delete: vi.fn(() => ({ eq: vi.fn(async () => ({ error: options.deleteError ?? null })) })),
    update: vi.fn(() => ({ eq: vi.fn(async () => ({ error: options.updateError ?? null })) })),
  };
}

function nativeSub(id: string, riderId: string, token: string): PushSubscriptionRow {
  return {
    id,
    rider_id: riderId,
    platform: 'native',
    token,
    p256dh: null,
    auth: null,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    last_error_at: null,
    error_count: 0,
  };
}

const NATIVE_SUB = nativeSub(
  'aaaa1111-0000-4000-8000-000000000001',
  RIDER_A,
  'fcm-token-a',
);
const NATIVE_SUB_B = nativeSub(
  'aaaa1111-0000-4000-8000-000000000002',
  RIDER_B,
  'fcm-token-b',
);
const WEB_SUB: PushSubscriptionRow = {
  id: 'aaaa1111-0000-4000-8000-000000000003',
  rider_id: RIDER_A,
  platform: 'web',
  token: 'https://fcm.googleapis.com/fcm/send/web-endpoint-1',
  p256dh: 'p256dh-key',
  auth: 'auth-key',
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  last_error_at: null,
  error_count: 0,
};

const ORDER = {
  id: 'o1',
  payment_method: 'cod',
  total_amount: 685,
  distance_km: 3.95,
  restaurant_id: TENANT_ID,
};

function mockDb(options: {
  order?: unknown;
  members?: unknown[];
  subs?: PushSubscriptionRow[];
  push?: PushTableOptions;
} = {}) {
  const order = orderQuery({
    data: options.order === undefined ? ORDER : options.order,
  });
  const members = membershipQuery(options.members ?? [{ rider_id: RIDER_A }]);
  const push = pushTable({ subs: options.subs ?? [NATIVE_SUB, WEB_SUB], ...options.push });
  fromMock.mockImplementation((table: string) => {
    if (table === 'orders') return order as never;
    if (table === 'rider_memberships') return members as never;
    if (table === 'push_subscriptions') return push as never;
    throw new Error(`unexpected table: ${table}`);
  });
  return { order, members, push };
}

beforeEach(() => {
  process.env.FCM_PROJECT_ID = 'proj-1';
  process.env.FCM_CLIENT_EMAIL = 'push@proj-1.iam.gserviceaccount.com';
  process.env.FCM_PRIVATE_KEY = '-----BEGIN PRIVATE KEY-----\nX\n-----END PRIVATE KEY-----';
  process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY = 'B-public';
  process.env.VAPID_PRIVATE_KEY = 'priv';
  fromMock.mockReset();
  afterMock.mockReset();
  sendNotification.mockReset();
  sendNotification.mockImplementation(async () => ({ statusCode: 201 }));
  vi.mocked(logger.log).mockClear();
  vi.mocked(logger.warn).mockClear();
  vi.mocked(logger.error).mockClear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('notifyRidersOfOrder', () => {
  it('fans an order out to native and web subscriptions of the active tenant', async () => {
    const db = mockDb();
    const fcmRes = vi.fn(async () => ({ ok: true, status: 200 }));
    vi.stubGlobal('fetch', fcmRes);

    await notifyRidersOfOrder('o1');

    expect(db.members.eq).toHaveBeenCalledWith('restaurant_id', TENANT_ID);
    expect(db.members.eq).toHaveBeenCalledWith('status', 'active');
    expect(fcmRes).toHaveBeenCalledTimes(1);
    const [url, init] = fcmRes.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain('https://fcm.googleapis.com/v1/projects/proj-1/messages:send');
    expect(String(init?.body)).toContain('"token":"fcm-token-a"');
    expect(sendNotification).toHaveBeenCalledTimes(1);
    const [sub] = sendNotification.mock.calls[0] as unknown as [{ endpoint: string }];
    expect(sub.endpoint).toBe(WEB_SUB.token);
  });

  it('includes frozen rider_earning in the push notification body when available', async () => {
    mockDb({ order: { ...ORDER, rider_earning: 48 } });
    const fcmRes = vi.fn(async () => ({ ok: true, status: 200 }));
    vi.stubGlobal('fetch', fcmRes);

    await notifyRidersOfOrder('o1');

    const [, init] = fcmRes.mock.calls[0] as unknown as [string, RequestInit];
    expect(String(init?.body)).toContain('₹48');
  });

  it('never rings a rider whose active membership is another tenant', async () => {
    // The order is tenant A. Only rider A is an active member there; B's
    // subscription row exists but must be filtered out before delivery.
    const db = mockDb({ members: [{ rider_id: RIDER_A }], subs: [NATIVE_SUB, NATIVE_SUB_B] });
    const fcmRes = vi.fn(async () => ({ ok: true, status: 200 }));
    vi.stubGlobal('fetch', fcmRes);

    await notifyRidersOfOrder('o1');

    expect(db.push.select).toHaveBeenCalled();
    const selectSub = (db.push.select.mock.calls[0] as unknown[])[0];
    expect(selectSub).toBe('*');
    const subsIn = (db.push.select.mock.results[0].value as { in: ReturnType<typeof vi.fn> }).in;
    expect(subsIn).toHaveBeenCalledWith('rider_id', [RIDER_A]);

    expect(fcmRes).toHaveBeenCalledTimes(1);
    const [, init] = fcmRes.mock.calls[0] as unknown as [string, RequestInit];
    expect(String(init?.body)).toContain('fcm-token-a');
    expect(String(init?.body)).not.toContain('fcm-token-b');
  });

  it('sends nothing when the order tenant has no active riders', async () => {
    const db = mockDb({ members: [], subs: [NATIVE_SUB] });
    const fcmRes = vi.fn(async () => ({ ok: true, status: 200 }));
    vi.stubGlobal('fetch', fcmRes);

    await notifyRidersOfOrder('o1');

    expect(db.push.select).not.toHaveBeenCalled();
    expect(fcmRes).not.toHaveBeenCalled();
  });

  it('sends nothing when the order has no tenant', async () => {
    const db = mockDb({ order: { ...ORDER, restaurant_id: null } });
    const fcmRes = vi.fn(async () => ({ ok: true, status: 200 }));
    vi.stubGlobal('fetch', fcmRes);

    await notifyRidersOfOrder('o1');

    expect(db.members.select).not.toHaveBeenCalled();
    expect(fcmRes).not.toHaveBeenCalled();
  });

  it('deletes a web subscription after a 410 from the push service', async () => {
    const db = mockDb({ subs: [WEB_SUB] });
    sendNotification.mockImplementationOnce(async () => {
      throw Object.assign(new Error('gone'), { statusCode: 410 });
    });

    await notifyRidersOfOrder('o1');

    expect(db.push.delete).toHaveBeenCalled();
  });

  it('stamps last_error_at on a transient failure instead of throwing', async () => {
    const db = mockDb({ subs: [WEB_SUB] });
    sendNotification.mockImplementationOnce(async () => {
      throw Object.assign(new Error('boom'), { statusCode: 503 });
    });

    await expect(notifyRidersOfOrder('o1')).resolves.toBeUndefined();
    expect(db.push.update).toHaveBeenCalled();
  });

  it('is silent when there are no subscriptions and when the order is missing', async () => {
    mockDb({ order: null });
    await expect(notifyRidersOfOrder('missing')).resolves.toBeUndefined();

    mockDb({ subs: [] });
    await expect(notifyRidersOfOrder('o1')).resolves.toBeUndefined();
    expect(sendNotification).not.toHaveBeenCalled();
  });

  it('never throws when the push fetch rejects', async () => {
    mockDb({ subs: [NATIVE_SUB] });
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('network down'); }));

    await expect(notifyRidersOfOrder('o1')).resolves.toBeUndefined();
    expect(logger.error).toHaveBeenCalled();
  });

  it('logs fan-out timing and provider responses without leaking push tokens', async () => {
    mockDb({ subs: [NATIVE_SUB, WEB_SUB] });
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200 })));

    await notifyRidersOfOrder('o1');

    const serialized = JSON.stringify(vi.mocked(logger.log).mock.calls);
    expect(serialized).not.toContain(NATIVE_SUB.token);
    expect(serialized).not.toContain(WEB_SUB.token);
    expect(serialized).not.toContain('mock-access-token');
    expect(serialized).not.toContain('priv');

    const messages = vi.mocked(logger.log).mock.calls.map(([msg]) => String(msg));
    expect(messages.some((m) => m.includes('fcm oauth token'))).toBe(true);
    expect(messages.some((m) => m.includes('fanout start'))).toBe(true);
    expect(messages.some((m) => m.includes('fanout complete'))).toBe(true);
    expect(messages.filter((m) => m.includes('provider response'))).toHaveLength(2);
  });

  it('shows only the total rider_earning in push notification body with no component labels', async () => {
    mockDb({ order: { ...ORDER, rider_earning: 67 }, subs: [NATIVE_SUB] });
    const fcmRes = vi.fn(async () => ({ ok: true, status: 200 }));
    vi.stubGlobal('fetch', fcmRes);

    await notifyRidersOfOrder('o1');

    const [, init] = fcmRes.mock.calls[0] as unknown as [string, RequestInit];
    const bodyText = String(init?.body ?? '');
    expect(bodyText).toContain('₹67');
    expect(bodyText).not.toMatch(/Base pay|Return pay|Peak pay/i);
  });
});

describe('scheduleRiderOrderPush', () => {
  it('defers the notify call to after() when the request context supports it', async () => {
    const callbacks: Array<() => Promise<void> | void> = [];
    afterMock.mockImplementation((cb: () => Promise<void> | void) => {
      callbacks.push(cb);
    });
    const notify = vi.fn(async () => undefined);

    scheduleRiderOrderPush('o1', notify);

    expect(afterMock).toHaveBeenCalledTimes(1);
    expect(notify).not.toHaveBeenCalled();

    await callbacks[0]();
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith('o1');
  });

  it('falls back to a detached notify call when after() throws outside request scope', async () => {
    afterMock.mockImplementation(() => {
      throw new Error('after was called outside a request scope');
    });
    const notify = vi.fn(async () => undefined);

    expect(() => scheduleRiderOrderPush('o2', notify)).not.toThrow();
    await vi.waitFor(() => expect(notify).toHaveBeenCalledWith('o2'));
  });

  it('swallows and logs errors when the scheduled notify rejects', async () => {
    const callbacks: Array<() => Promise<void> | void> = [];
    afterMock.mockImplementation((cb: () => Promise<void> | void) => {
      callbacks.push(cb);
    });
    const notify = vi.fn(async () => {
      throw new Error('push failed');
    });

    scheduleRiderOrderPush('o3', notify);
    await expect(callbacks[0]()).resolves.toBeUndefined();
    expect(logger.error).toHaveBeenCalled();
  });
});
