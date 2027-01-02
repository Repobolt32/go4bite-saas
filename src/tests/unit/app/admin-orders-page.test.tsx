import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render } from '@testing-library/react';

const mocks = vi.hoisted(() => ({
  verifyAdminSession: vi.fn(),
  getTenantSlugFromHeaders: vi.fn(),
  getRequestTenant: vi.fn(),
  redirect: vi.fn(),
  from: vi.fn(),
  readOwnerOrders: vi.fn(),
  readCancelledOrders: vi.fn(),
  ownerClient: vi.fn(() => null),
}));

vi.mock('@/lib/auth', () => ({ verifyAdminSession: mocks.verifyAdminSession }));
vi.mock('@/lib/tenant', () => ({
  getTenantSlugFromHeaders: mocks.getTenantSlugFromHeaders,
}));
vi.mock('@/lib/requestTenant', () => ({ getRequestTenant: mocks.getRequestTenant }));
vi.mock('next/navigation', () => ({ redirect: mocks.redirect }));
vi.mock('@/lib/supabaseAdmin', () => ({ supabaseAdmin: { from: mocks.from } }));
vi.mock('@/lib/ownerOrdersRead', () => ({ readOwnerOrders: mocks.readOwnerOrders }));
vi.mock('@/lib/cancelledOrdersRead', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/cancelledOrdersRead')>();
  return {
    ...actual,
    readCancelledOrders: mocks.readCancelledOrders,
  };
});
vi.mock('@/components/owner/OwnerDashboardClient', () => ({ default: mocks.ownerClient }));

import AdminOrdersPage from '@/app/admin/orders/page';
import { createEmptyCancelledOrdersPage, type CancelledOrdersPage } from '@/lib/cancelledOrdersRead';

class RedirectError extends Error {
  constructor(public href: string) {
    super(`NEXT_REDIRECT:${href}`);
  }
}

type QueryResult = { data?: unknown; error?: { message: string } | null };

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function settingsBuilder(result: QueryResult) {
  const q: Record<string, unknown> = {};
  for (const method of ['select', 'eq', 'single']) {
    q[method] = vi.fn(() => q);
  }
  (q as { then: (resolve: (value: QueryResult) => void) => void }).then = (resolve) =>
    Promise.resolve(result).then(resolve);
  return q;
}

async function flushMicrotasks(ticks = 10) {
  for (let i = 0; i < ticks; i += 1) await Promise.resolve();
}

async function flushUntil(predicate: () => boolean, maxTicks = 50) {
  for (let i = 0; i < maxTicks; i += 1) {
    if (predicate()) return;
    await Promise.resolve();
  }
}

function capturedProps() {
  expect(mocks.ownerClient).toHaveBeenCalled();
  return mocks.ownerClient.mock.calls[0][0] as {
    initialOrders: Array<{ id: string; items: unknown }>;
    initialOnlineStatus: boolean;
    initialCancelledData: CancelledOrdersPage;
  };
}

const PATH_TENANT = {
  kind: 'path' as const,
  tenant: { id: 'tenant-1', slug: 'demo', name: 'Demo', status: 'active' },
};

const CANCELLED_PAGE: CancelledOrdersPage = {
  orders: [{ id: 'ord-c1' } as never],
  linkedOrder: null,
  highlightedId: null,
  returns: {},
  query: '',
  page: 1,
  nextPage: null,
};

describe('/admin/orders page data loader', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-17T10:00:00.000Z'));
    mocks.redirect.mockReset();
    mocks.redirect.mockImplementation((href: string) => {
      throw new RedirectError(href);
    });
    mocks.getTenantSlugFromHeaders.mockReset();
    mocks.getTenantSlugFromHeaders.mockResolvedValue(null);
    mocks.verifyAdminSession.mockReset();
    mocks.verifyAdminSession.mockResolvedValue({ success: true, session: { role: 'admin' } });
    mocks.getRequestTenant.mockReset();
    mocks.getRequestTenant.mockResolvedValue({ kind: 'apex' });
    mocks.from.mockReset();
    mocks.from.mockImplementation(() => settingsBuilder({ data: { delivery_enabled: true }, error: null }));
    mocks.readOwnerOrders.mockReset();
    mocks.readOwnerOrders.mockResolvedValue({ success: true, data: [] });
    mocks.readCancelledOrders.mockReset();
    mocks.readCancelledOrders.mockResolvedValue({ success: true, data: CANCELLED_PAGE });
    mocks.ownerClient.mockClear();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('redirects an unauthenticated visitor to login before any data query', async () => {
    mocks.verifyAdminSession.mockResolvedValue({ success: false, error: 'Unauthorized' });

    await expect(
      AdminOrdersPage({ searchParams: Promise.resolve({}) }),
    ).rejects.toThrow('NEXT_REDIRECT:/admin/login');

    expect(mocks.redirect).toHaveBeenCalledWith('/admin/login');
    expect(mocks.getRequestTenant).not.toHaveBeenCalled();
    expect(mocks.from).not.toHaveBeenCalled();
    expect(mocks.readOwnerOrders).not.toHaveBeenCalled();
    expect(mocks.readCancelledOrders).not.toHaveBeenCalled();
  });

  it('preserves the tenant slug when redirecting an unauthenticated visitor', async () => {
    mocks.getTenantSlugFromHeaders.mockResolvedValue('demo');
    mocks.verifyAdminSession.mockResolvedValue({ success: false, error: 'Unauthorized' });

    await expect(
      AdminOrdersPage({ searchParams: Promise.resolve({}) }),
    ).rejects.toThrow('NEXT_REDIRECT:/demo/admin/login');

    expect(mocks.redirect).toHaveBeenCalledWith('/demo/admin/login');
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it('redirects a non-admin session to login before any data query', async () => {
    mocks.verifyAdminSession.mockResolvedValue({ success: true, session: { role: 'rider' } });

    await expect(
      AdminOrdersPage({ searchParams: Promise.resolve({}) }),
    ).rejects.toThrow('NEXT_REDIRECT:/admin/login');

    expect(mocks.redirect).toHaveBeenCalledWith('/admin/login');
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it('runs auth first and queries active, cancelled, and delivery setting concurrently after auth', async () => {
    const auth = createDeferred<{ success: boolean; session?: { role: string } }>();
    mocks.verifyAdminSession.mockReturnValue(auth.promise);
    const active = createDeferred<{ success: boolean; data: unknown[] }>();
    const cancelled = createDeferred<{ success: boolean; data: CancelledOrdersPage }>();
    const settings = createDeferred<QueryResult>();
    mocks.readOwnerOrders.mockReturnValue(active.promise);
    mocks.readCancelledOrders.mockReturnValue(cancelled.promise);
    mocks.from.mockImplementation(() => settingsBuilder(settings.promise as never));

    let settled = false;
    const pagePromise = AdminOrdersPage({ searchParams: Promise.resolve({}) }).then((page) => {
      settled = true;
      return page;
    });

    await flushMicrotasks();
    expect(mocks.getRequestTenant).not.toHaveBeenCalled();
    expect(mocks.from).not.toHaveBeenCalled();
    expect(mocks.readOwnerOrders).not.toHaveBeenCalled();
    expect(mocks.readCancelledOrders).not.toHaveBeenCalled();

    auth.resolve({ success: true, session: { role: 'admin' } });
    await flushUntil(
      () =>
        mocks.readOwnerOrders.mock.calls.length > 0 &&
        mocks.readCancelledOrders.mock.calls.length > 0 &&
        mocks.from.mock.calls.length > 0,
    );

    expect(mocks.readOwnerOrders).toHaveBeenCalledWith(null, { query: undefined });
    expect(mocks.readCancelledOrders).toHaveBeenCalledWith(null, {
      query: undefined,
      page: undefined,
      order: undefined,
      orderId: undefined,
    });
    expect(settled).toBe(false);

    // Neither data read has resolved yet, so all three queries are in flight together.
    settings.resolve({ data: { delivery_enabled: false }, error: null });
    await flushMicrotasks();
    expect(settled).toBe(false);

    active.resolve({ success: true, data: [] });
    cancelled.resolve({ success: true, data: CANCELLED_PAGE });
    const page = await pagePromise;
    expect(settled).toBe(true);

    render(page);
    expect(capturedProps().initialOnlineStatus).toBe(false);
    expect(capturedProps().initialCancelledData).toEqual(CANCELLED_PAGE);
  });

  it('passes the path tenant to both readers and maps active order payloads', async () => {
    mocks.getRequestTenant.mockResolvedValue(PATH_TENANT);
    mocks.readOwnerOrders.mockResolvedValue({
      success: true,
      data: [
        {
          id: 'ord-delivered',
          items: '[{"name":"Dosa","quantity":2,"price":80}]',
        },
        { id: 'ord-confirmed', items: '[]' },
      ],
    });
    mocks.readCancelledOrders.mockResolvedValue({ success: true, data: CANCELLED_PAGE });
    mocks.from.mockImplementation(() => settingsBuilder({ data: { delivery_enabled: false }, error: null }));

    const page = await AdminOrdersPage({ searchParams: Promise.resolve({}) });
    render(page);

    const props = capturedProps();
    expect(props.initialOnlineStatus).toBe(false);
    expect(props.initialOrders.map((order) => order.id)).toEqual(['ord-delivered', 'ord-confirmed']);
    const deliveredOrder = props.initialOrders.find((order) => order.id === 'ord-delivered');
    expect(deliveredOrder?.items).toEqual([{ name: 'Dosa', quantity: 2, price: 80 }]);
    expect(props.initialCancelledData).toEqual(CANCELLED_PAGE);

    expect(mocks.readOwnerOrders).toHaveBeenCalledWith('tenant-1', { query: undefined });
    expect(mocks.readCancelledOrders).toHaveBeenCalledWith('tenant-1', {
      query: undefined,
      page: undefined,
      order: undefined,
      orderId: undefined,
    });
    expect(mocks.from).toHaveBeenCalledTimes(1);
    expect(mocks.from).toHaveBeenCalledWith('app_settings');
  });

  it('renders empty active and cancelled views for an invalid tenant slug without calling the readers', async () => {
    mocks.getRequestTenant.mockResolvedValue({ kind: 'invalid', error: 'Unknown restaurant' });
    mocks.from.mockImplementation(() => settingsBuilder({ data: { delivery_enabled: false }, error: null }));

    const page = await AdminOrdersPage({ searchParams: Promise.resolve({ cancelled_q: 'Asha' }) });
    render(page);

    expect(mocks.readOwnerOrders).not.toHaveBeenCalled();
    expect(mocks.readCancelledOrders).not.toHaveBeenCalled();
    expect(mocks.from).toHaveBeenCalledTimes(1);
    expect(mocks.from).toHaveBeenCalledWith('app_settings');
    expect(capturedProps().initialOrders).toEqual([]);
    expect(capturedProps().initialCancelledData).toEqual(createEmptyCancelledOrdersPage('Asha'));
    expect(capturedProps().initialOnlineStatus).toBe(false);
  });

  it('sanitizes active and cancelled search parameters and forwards linked-order params', async () => {
    mocks.getRequestTenant.mockResolvedValue(PATH_TENANT);

    const page = await AdminOrdersPage({
      searchParams: Promise.resolve({
        q: ' 999,(744 ',
        cancelled_q: ' Riya,(987 ',
        page: '2',
        order: 'ord-1',
        orderId: '11111111-1111-4111-8111-111111111111',
      }),
    });
    render(page);

    expect(mocks.readOwnerOrders).toHaveBeenCalledWith('tenant-1', { query: '999744' });
    expect(mocks.readCancelledOrders).toHaveBeenCalledWith('tenant-1', {
      query: 'Riya987',
      page: '2',
      order: 'ord-1',
      orderId: '11111111-1111-4111-8111-111111111111',
    });
    expect(capturedProps().initialOnlineStatus).toBe(true);
  });

  it('logs search errors and falls back to online when delivery_enabled is absent', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.readOwnerOrders.mockResolvedValue({ success: false, error: 'search failed' });
    mocks.readCancelledOrders.mockResolvedValue({
      success: false,
      error: 'cancelled failed',
    });
    mocks.from.mockImplementation(() => settingsBuilder({ data: { delivery_enabled: null }, error: null }));

    const page = await AdminOrdersPage({ searchParams: Promise.resolve({ q: 'Asha' }) });
    render(page);

    expect(errorSpy).toHaveBeenCalledWith('Search error:', 'search failed');
    expect(capturedProps().initialOrders).toEqual([]);
    expect(capturedProps().initialCancelledData).toEqual(createEmptyCancelledOrdersPage(''));
    expect(capturedProps().initialOnlineStatus).toBe(true);
  });

  it('falls back to an empty active list when the active reader rejects', async () => {
    mocks.readOwnerOrders.mockRejectedValue(new Error('boom'));
    mocks.from.mockImplementation(() => settingsBuilder({ data: { delivery_enabled: false }, error: null }));

    const page = await AdminOrdersPage({ searchParams: Promise.resolve({}) });
    render(page);

    expect(capturedProps().initialOrders).toEqual([]);
    expect(capturedProps().initialOnlineStatus).toBe(false);
  });
});
