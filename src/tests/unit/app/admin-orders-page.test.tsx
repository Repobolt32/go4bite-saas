import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render } from '@testing-library/react';

const mocks = vi.hoisted(() => ({
  verifyAdminSession: vi.fn(),
  getTenantSlugFromHeaders: vi.fn(),
  resolveReadTenant: vi.fn(),
  redirect: vi.fn(),
  from: vi.fn(),
  ownerClient: vi.fn(() => null),
}));

vi.mock('@/lib/auth', () => ({ verifyAdminSession: mocks.verifyAdminSession }));
vi.mock('@/lib/tenant', () => ({
  getTenantSlugFromHeaders: mocks.getTenantSlugFromHeaders,
}));
vi.mock('@/lib/requestTenant', () => ({ resolveReadTenant: mocks.resolveReadTenant }));
vi.mock('next/navigation', () => ({ redirect: mocks.redirect }));
vi.mock('@/lib/supabaseAdmin', () => ({ supabaseAdmin: { from: mocks.from } }));
vi.mock('@/components/owner/OwnerDashboardClient', () => ({ default: mocks.ownerClient }));

import AdminOrdersPage from '@/app/admin/orders/page';

class RedirectError extends Error {
  constructor(public href: string) {
    super(`NEXT_REDIRECT:${href}`);
  }
}

type QueryResult = { data?: unknown; error?: { message: string } | null };

type QueryCall = [method: string, ...args: unknown[]];

interface QueryRecorder {
  builder: Record<string, unknown>;
  calls: QueryCall[];
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createQueryRecorder(result: QueryResult | Promise<QueryResult>): QueryRecorder {
  const calls: QueryCall[] = [];
  const builder: Record<string, unknown> = {};
  for (const method of ['select', 'eq', 'or', 'order', 'limit', 'single']) {
    builder[method] = (...args: unknown[]) => {
      calls.push([method, ...args]);
      return builder;
    };
  }
  builder.then = (
    onFulfilled: (value: QueryResult) => unknown,
    onRejected?: (reason: unknown) => unknown,
  ) => {
    calls.push(['then']);
    return Promise.resolve(result).then(onFulfilled, onRejected);
  };
  return { builder, calls };
}

async function flushMicrotasks(ticks = 10) {
  for (let i = 0; i < ticks; i += 1) {
    await Promise.resolve();
  }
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
  };
}

const PATH_TENANT = {
  ok: true as const,
  tenantId: 'tenant-1',
  source: 'path' as const,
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
    mocks.resolveReadTenant.mockReset();
    mocks.resolveReadTenant.mockResolvedValue(PATH_TENANT);
    mocks.from.mockReset();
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
    expect(mocks.resolveReadTenant).not.toHaveBeenCalled();
    expect(mocks.from).not.toHaveBeenCalled();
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

  it('runs auth first and queries orders and the delivery setting concurrently after auth', async () => {
    const auth = createDeferred<{ success: boolean; session?: { role: string } }>();
    mocks.verifyAdminSession.mockReturnValue(auth.promise);

    const ordersResult = createDeferred<QueryResult>();
    const settingsResult = createDeferred<QueryResult>();
    const queries: QueryRecorder[] = [];
    mocks.from.mockImplementation((table: string) => {
      const query = createQueryRecorder(
        table === 'orders' ? ordersResult.promise : settingsResult.promise,
      );
      queries.push(query);
      return query.builder;
    });

    let settled = false;
    const pagePromise = AdminOrdersPage({ searchParams: Promise.resolve({}) }).then((page) => {
      settled = true;
      return page;
    });

    await flushMicrotasks();
    expect(mocks.from).not.toHaveBeenCalled();
    expect(mocks.resolveReadTenant).not.toHaveBeenCalled();

    auth.resolve({ success: true, session: { role: 'admin' } });
    await flushUntil(() => {
      const orders = queries.find((q) => q.calls.some((c) => c[0] === 'limit'));
      const settings = queries.find((q) => q.calls.some((c) => c[0] === 'single'));
      return Boolean(
        orders?.calls.some((c) => c[0] === 'then') &&
          settings?.calls.some((c) => c[0] === 'then'),
      );
    });

    const ordersQuery = queries.find((q) => q.calls.some((c) => c[0] === 'limit'));
    const settingsQuery = queries.find((q) => q.calls.some((c) => c[0] === 'single'));
    expect(ordersQuery).toBeDefined();
    expect(settingsQuery).toBeDefined();
    expect(ordersQuery!.calls.some((c) => c[0] === 'then')).toBe(true);
    expect(settingsQuery!.calls.some((c) => c[0] === 'then')).toBe(true);
    expect(settled).toBe(false);

    // Neither result has resolved yet, so both queries are in flight together.
    settingsResult.resolve({ data: { delivery_enabled: false }, error: null });
    await flushMicrotasks();
    expect(settled).toBe(false);

    ordersResult.resolve({ data: [], error: null });
    const page = await pagePromise;
    expect(settled).toBe(true);

    render(page);
    expect(capturedProps().initialOnlineStatus).toBe(false);
  });

  it('returns tenant-scoped, ordered orders and delivery status with the DB payloads', async () => {
    mocks.resolveReadTenant.mockResolvedValue(PATH_TENANT);
    const rows = [
      {
        id: 'ord-delivered',
        order_status: 'delivered',
        payment_method: 'cod',
        created_at: '2026-12-17T09:00:00.000Z',
        customer_name: 'Asha',
        items: '[{"name":"Dosa","quantity":2,"price":80}]',
      },
      {
        id: 'ord-confirmed',
        order_status: 'confirmed',
        payment_method: 'cod',
        created_at: '2026-12-17T09:30:00.000Z',
        items: '[]',
      },
    ];

    const queries = new Map<string, QueryRecorder>();
    mocks.from.mockImplementation((table: string) => {
      const result =
        table === 'orders'
          ? { data: rows, error: null }
          : { data: { delivery_enabled: false }, error: null };
      const query = createQueryRecorder(result);
      queries.set(table, query);
      return query.builder;
    });

    const page = await AdminOrdersPage({ searchParams: Promise.resolve({}) });
    render(page);

    const props = capturedProps();
    expect(props.initialOnlineStatus).toBe(false);
    expect(props.initialOrders.map((order) => order.id)).toEqual(['ord-delivered', 'ord-confirmed']);
    const deliveredOrder = props.initialOrders.find((order) => order.id === 'ord-delivered');
    expect(deliveredOrder?.items).toEqual([{ name: 'Dosa', quantity: 2, price: 80 }]);

    expect(mocks.from).toHaveBeenCalledTimes(2);
    expect(new Set(mocks.from.mock.calls.map((call) => call[0]))).toEqual(
      new Set(['orders', 'app_settings']),
    );

    const ordersQuery = queries.get('orders');
    expect(ordersQuery).toBeDefined();
    expect(ordersQuery!.calls).toContainEqual(['select', '*']);
    expect(ordersQuery!.calls).toContainEqual(['eq', 'restaurant_id', 'tenant-1']);
    expect(ordersQuery!.calls).toContainEqual(['order', 'created_at', { ascending: false }]);
    expect(ordersQuery!.calls).toContainEqual(['limit', 50]);
    expect(ordersQuery!.calls.some((call) => call[0] === 'or')).toBe(false);

    const settingsQuery = queries.get('app_settings');
    expect(settingsQuery).toBeDefined();
    expect(settingsQuery!.calls).toContainEqual(['select', 'delivery_enabled']);
    expect(settingsQuery!.calls).toContainEqual(['eq', 'id', 'global']);
    expect(settingsQuery!.calls).toContainEqual(['single']);
  });

  it('renders an empty order list for an invalid tenant slug without querying orders', async () => {
    mocks.resolveReadTenant.mockResolvedValue({
      ok: false,
      kind: 'invalid-slug',
      error: 'Unknown restaurant',
    });
    mocks.from.mockImplementation((table: string) => {
      if (table !== 'app_settings') throw new Error(`Unexpected table: ${table}`);
      return createQueryRecorder({ data: { delivery_enabled: false }, error: null }).builder;
    });

    const page = await AdminOrdersPage({ searchParams: Promise.resolve({}) });
    render(page);

    expect(mocks.from).toHaveBeenCalledTimes(1);
    expect(mocks.from).toHaveBeenCalledWith('app_settings');
    expect(capturedProps().initialOrders).toEqual([]);
    expect(capturedProps().initialOnlineStatus).toBe(false);
  });

  it('renders an empty order list on apex without a bridge tenant and never queries orders', async () => {
    mocks.resolveReadTenant.mockResolvedValue({
      ok: false,
      kind: 'no-bridge-tenant',
      error: 'Unknown restaurant',
    });
    mocks.from.mockImplementation((table: string) => {
      if (table !== 'app_settings') throw new Error(`Unexpected table: ${table}`);
      return createQueryRecorder({ data: { delivery_enabled: true }, error: null }).builder;
    });

    const page = await AdminOrdersPage({ searchParams: Promise.resolve({}) });
    render(page);

    expect(mocks.from).toHaveBeenCalledTimes(1);
    expect(mocks.from).toHaveBeenCalledWith('app_settings');
    expect(capturedProps().initialOrders).toEqual([]);
    expect(capturedProps().initialOnlineStatus).toBe(true);
  });

  it('scopes apex orders to the configured deployment bridge tenant', async () => {
    mocks.resolveReadTenant.mockResolvedValue({
      ok: true,
      tenantId: 'bridge-tenant',
      source: 'bridge',
    });
    const queries = new Map<string, QueryRecorder>();
    mocks.from.mockImplementation((table: string) => {
      const result =
        table === 'orders'
          ? { data: [{ id: 'ord-bridge', order_status: 'delivered', items: '[]' }], error: null }
          : { data: { delivery_enabled: true }, error: null };
      const query = createQueryRecorder(result);
      queries.set(table, query);
      return query.builder;
    });

    const page = await AdminOrdersPage({ searchParams: Promise.resolve({}) });
    render(page);

    expect(capturedProps().initialOrders.map((order) => order.id)).toEqual(['ord-bridge']);
    const ordersQuery = queries.get('orders');
    expect(ordersQuery).toBeDefined();
    expect(ordersQuery!.calls).toContainEqual(['eq', 'restaurant_id', 'bridge-tenant']);
  });

  it('applies the sanitized search clause and keeps the newest-first 50-row window', async () => {
    mocks.resolveReadTenant.mockResolvedValue(PATH_TENANT);
    const queries = new Map<string, QueryRecorder>();
    mocks.from.mockImplementation((table: string) => {
      const result =
        table === 'orders'
          ? { data: [{ id: 'ord-search', order_status: 'delivered', items: '[]' }], error: null }
          : { data: { delivery_enabled: true }, error: null };
      const query = createQueryRecorder(result);
      queries.set(table, query);
      return query.builder;
    });

    const page = await AdminOrdersPage({
      searchParams: Promise.resolve({ q: ' 999,(744 ' }),
    });
    render(page);

    expect(capturedProps().initialOrders.map((order) => order.id)).toEqual(['ord-search']);
    expect(capturedProps().initialOnlineStatus).toBe(true);

    const ordersQuery = queries.get('orders');
    expect(ordersQuery).toBeDefined();
    expect(ordersQuery!.calls).toContainEqual(['eq', 'restaurant_id', 'tenant-1']);
    expect(ordersQuery!.calls).toContainEqual([
      'or',
      'customer_phone.ilike.%999744%,customer_name.ilike.%999744%,friendly_id.ilike.%999744%',
    ]);
    expect(ordersQuery!.calls).toContainEqual(['order', 'created_at', { ascending: false }]);
    expect(ordersQuery!.calls).toContainEqual(['limit', 50]);
  });

  it('logs search errors and falls back to online when delivery_enabled is absent', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.from.mockImplementation((table: string) => {
      const result =
        table === 'orders'
          ? { data: null, error: { message: 'search failed' } }
          : { data: { delivery_enabled: null }, error: null };
      return createQueryRecorder(result).builder;
    });

    const page = await AdminOrdersPage({
      searchParams: Promise.resolve({ q: 'Asha' }),
    });
    render(page);

    expect(errorSpy).toHaveBeenCalledWith('Search error:', { message: 'search failed' });
    expect(capturedProps().initialOrders).toEqual([]);
    expect(capturedProps().initialOnlineStatus).toBe(true);
  });
});
