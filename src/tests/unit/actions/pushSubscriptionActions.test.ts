import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('next/headers', () => ({ cookies: vi.fn(async () => ({ get: () => ({ value: 'tok' }) })) }));
vi.mock('@/lib/supabaseAdmin', () => ({ supabaseAdmin: { from: vi.fn() } }));
vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn(), info: vi.fn() } }));

const getSession = vi.fn();
vi.mock('@/app/actions/riderActions.server', () => ({
  getRiderSession: (...a: unknown[]) => getSession(...(a as [])),
}));

import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { savePushSubscription, deletePushSubscription } from '@/app/actions/pushSubscriptionActions';

const fromMock = vi.mocked(supabaseAdmin.from);

beforeEach(() => {
  fromMock.mockReset();
  getSession.mockReset();
  getSession.mockResolvedValue({
    success: true,
    rider: {
      id: '715b7303-df37-4d14-a005-fbc5131ddd76',
      name: 'akki',
      phone: '9876543210',
      restaurantId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    },
    token: 'tok',
  });
});

describe('savePushSubscription', () => {
  it('rejects unauthenticated riders', async () => {
    getSession.mockResolvedValueOnce({ success: false, error: 'Unauthorized' });
    const res = await savePushSubscription({ platform: 'web', token: 'https://push.example/1', p256dh: 'p', auth: 'a' });
    expect(res.success).toBe(false);
    expect(fromMock).not.toHaveBeenCalled();
  });

  it('rejects a rider with no active tenant membership', async () => {
    getSession.mockResolvedValueOnce({
      success: true,
      rider: { id: '715b7303-df37-4d14-a005-fbc5131ddd76', name: 'akki', phone: '9876543210', restaurantId: null },
      token: 'tok',
    });
    const res = await savePushSubscription({ platform: 'web', token: 'https://push.example/1', p256dh: 'p', auth: 'a' });
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/no active restaurant membership/i);
    expect(fromMock).not.toHaveBeenCalled();
  });

  it('rejects short tokens', async () => {
    const res = await savePushSubscription({ platform: 'native', token: 'short' });
    expect(res.success).toBe(false);
    expect(fromMock).not.toHaveBeenCalled();
  });

  it('rejects non-https endpoints for the web platform', async () => {
    const res = await savePushSubscription({ platform: 'web', token: 'http://insecure.example/1' });
    expect(res.success).toBe(false);
    expect(fromMock).not.toHaveBeenCalled();
  });

  const ownerLookup = (owner: string | null) => ({
    select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: owner ? { rider_id: owner } : null, error: null }) }) }),
  });

  it('upserts a valid subscription keyed on token', async () => {
    const upsert = vi.fn(async () => ({ error: null }));
    fromMock
      .mockReturnValueOnce(ownerLookup(null) as never)
      .mockReturnValueOnce({ upsert } as never);

    const res = await savePushSubscription({
      platform: 'web',
      token: 'https://push.example/1',
      p256dh: 'p',
      auth: 'a',
    });

    expect(res.success).toBe(true);
    expect(upsert).toHaveBeenCalledWith(
      expect.objectContaining({ rider_id: '715b7303-df37-4d14-a005-fbc5131ddd76', platform: 'web', token: 'https://push.example/1' }),
      { onConflict: 'token' },
    );
  });

  it('P8: refuses to steal a token owned by another rider', async () => {
    const upsert = vi.fn(async () => ({ error: null }));
    fromMock
      .mockReturnValueOnce(ownerLookup('99999999-9999-4999-8999-999999999999') as never)
      .mockReturnValueOnce({ upsert } as never);

    const res = await savePushSubscription({
      platform: 'web',
      token: 'https://push.example/victim',
      p256dh: 'p',
      auth: 'a',
    });

    expect(res.success).toBe(false);
    expect(res.error).toMatch(/another rider/i);
    expect(upsert).not.toHaveBeenCalled();
  });

  it('P8: refreshes the caller own token in place', async () => {
    const upsert = vi.fn(async () => ({ error: null }));
    fromMock
      .mockReturnValueOnce(ownerLookup('715b7303-df37-4d14-a005-fbc5131ddd76') as never)
      .mockReturnValueOnce({ upsert } as never);

    const res = await savePushSubscription({
      platform: 'native',
      token: 'https://push.example/own',
    });

    expect(res.success).toBe(true);
    expect(upsert).toHaveBeenCalledTimes(1);
  });
});

describe('deletePushSubscription', () => {
  it('requires a session', async () => {
    getSession.mockResolvedValueOnce({ success: false, error: 'Unauthorized' });
    const res = await deletePushSubscription('https://push.example/1');
    expect(res.success).toBe(false);
    expect(fromMock).not.toHaveBeenCalled();
  });

  it('rejects a rider with no active tenant membership', async () => {
    getSession.mockResolvedValueOnce({
      success: true,
      rider: { id: '715b7303-df37-4d14-a005-fbc5131ddd76', name: 'akki', phone: '9876543210', restaurantId: null },
      token: 'tok',
    });
    const res = await deletePushSubscription('https://push.example/1');
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/no active restaurant membership/i);
    expect(fromMock).not.toHaveBeenCalled();
  });

  it('P8: deletes only the caller subscription (token + rider_id)', async () => {
    const chain = { delete: vi.fn(() => chain), eq: vi.fn() };
    chain.eq
      .mockReturnValueOnce(chain)
      .mockResolvedValueOnce({ error: null });
    fromMock.mockReturnValue(chain as never);
    const res = await deletePushSubscription('https://push.example/1');
    expect(res.success).toBe(true);
    expect(chain.eq).toHaveBeenNthCalledWith(1, 'token', 'https://push.example/1');
    expect(chain.eq).toHaveBeenNthCalledWith(2, 'rider_id', '715b7303-df37-4d14-a005-fbc5131ddd76');
  });
});
