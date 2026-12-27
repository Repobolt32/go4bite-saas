import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';

const mocks = vi.hoisted(() => ({
  verifyRapidoDropToken: vi.fn(),
  tenantDb: vi.fn(),
  supabaseFrom: vi.fn(),
}));

vi.mock('@/lib/rapidoDropToken', async () => {
  const actual = await vi.importActual<typeof import('@/lib/rapidoDropToken')>(
    '@/lib/rapidoDropToken',
  );
  return {
    ...actual,
    verifyRapidoDropToken: mocks.verifyRapidoDropToken,
  };
});

vi.mock('@/lib/tenantDb', () => ({
  tenantDb: mocks.tenantDb,
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: { from: mocks.supabaseFrom },
}));

import RapidoDropPage, { metadata, dynamic } from '@/app/drop/[token]/page';

const ORDER_ID = '123e4567-e89b-12d3-a456-426614174000';
const TENANT_ID = '987e6543-e21b-12d3-a456-426614174999';
const UNAVAILABLE =
  'Link expired or no longer available — open the Rapido panel on the dashboard again.';

const ELIGIBLE_ORDER = {
  customer_name: 'Jane Doe',
  customer_phone: '9876543210',
  delivery_address: '123 MG Road, Bengaluru',
  lat: 12.9716,
  lng: 77.5946,
  order_status: 'ready',
  rider_id: null,
  deleted_at: null,
};

type QueryResult = { data: unknown; error: { message: string } | null };

let queryResult: QueryResult;
let selectCalls: Array<[string, string]>;
let queryCalls: Array<[string, ...unknown[]]>;

function resetQuery() {
  selectCalls = [];
  queryCalls = [];
  mocks.tenantDb.mockImplementation(() => ({
    select: (table: string, columns: string) => {
      selectCalls.push([table, columns]);
      const chain: Record<string, unknown> = {};
      for (const method of ['eq', 'in', 'is', 'maybeSingle', 'single']) {
        chain[method] = (...args: unknown[]) => {
          queryCalls.push([method, ...args]);
          if (method === 'maybeSingle' || method === 'single') {
            return Promise.resolve(queryResult);
          }
          return chain;
        };
      }
      return chain;
    },
  }));
}

async function renderPage(token = 'valid-token') {
  const page = await RapidoDropPage({ params: Promise.resolve({ token }) });
  return render(page);
}

describe('Rapido Drop Page', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.verifyRapidoDropToken.mockResolvedValue({
      valid: true,
      orderId: ORDER_ID,
      restaurantId: TENANT_ID,
    });
    queryResult = { data: ELIGIBLE_ORDER, error: null };
    resetQuery();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('is force-dynamic and sets robots noindex/nofollow and referrer no-referrer metadata', () => {
    expect(dynamic).toBe('force-dynamic');
    expect(metadata.robots).toMatchObject({ index: false, follow: false });
    expect(metadata.referrer).toBe('no-referrer');
  });

  it('reads via tenantDb(restaurantId) and renders only receiver rows with copy + Open Rapido button', async () => {
    const { container } = await renderPage();

    expect(mocks.verifyRapidoDropToken).toHaveBeenCalledWith('valid-token');
    expect(mocks.supabaseFrom).not.toHaveBeenCalled();
    expect(mocks.tenantDb).toHaveBeenCalledWith(TENANT_ID);
    expect(selectCalls[0]?.[0]).toBe('orders');
    expect(queryCalls).toContainEqual(['eq', 'id', ORDER_ID]);

    const selectedCols = selectCalls[0]?.[1] ?? '';
    expect(selectedCols).not.toContain('total_amount');
    expect(selectedCols).not.toContain('items');
    expect(selectedCols).not.toContain('payment_method');

    expect(screen.getByText('Jane Doe')).toBeInTheDocument();
    expect(screen.getByText('9876543210')).toBeInTheDocument();
    expect(screen.getByText('123 MG Road, Bengaluru')).toBeInTheDocument();
    expect(screen.getByText('12.9716, 77.5946')).toBeInTheDocument();

    expect(screen.getByRole('button', { name: /copy receiver name/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /copy phone/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /copy address/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /copy location/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /open rapido/i })).toBeInTheDocument();

    const text = container.textContent ?? '';
    expect(text).not.toContain(ORDER_ID);
    expect(text).not.toContain(TENANT_ID);
    expect(text).not.toMatch(/maps\.google|goo\.gl|plus code/i);
    expect(text).not.toMatch(/₹|inr\b|cod\b/i);
  });

  it('renders the preparing status as eligible too', async () => {
    queryResult = { data: { ...ELIGIBLE_ORDER, order_status: 'preparing' }, error: null };

    await renderPage();

    expect(screen.getByText('Jane Doe')).toBeInTheDocument();
    expect(screen.queryByText(UNAVAILABLE)).not.toBeInTheDocument();
  });

  it('hides the Location row when lat or lng is missing', async () => {
    queryResult = { data: { ...ELIGIBLE_ORDER, lat: null, lng: null }, error: null };

    await renderPage();

    expect(screen.getByText('Jane Doe')).toBeInTheDocument();
    expect(screen.queryByText('Location')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /copy location/i })).not.toBeInTheDocument();
  });

  it('hides the Location row when only one coordinate is present', async () => {
    queryResult = { data: { ...ELIGIBLE_ORDER, lat: 12.9716, lng: null }, error: null };

    await renderPage();

    expect(screen.queryByText('Location')).not.toBeInTheDocument();
    expect(screen.queryByText(/12\.9716/)).not.toBeInTheDocument();
  });

  it('rejects an invalid or expired token without querying the database or exposing PII', async () => {
    mocks.verifyRapidoDropToken.mockResolvedValue({ valid: false, error: 'jwt expired' });

    const { container } = await renderPage('expired-token');

    expect(screen.getByText(UNAVAILABLE)).toBeInTheDocument();
    expect(mocks.tenantDb).not.toHaveBeenCalled();
    expect(mocks.supabaseFrom).not.toHaveBeenCalled();
    expect(container.textContent).not.toContain('Jane Doe');
    expect(container.textContent).not.toContain('9876543210');
    expect(container.textContent).not.toContain('123 MG Road');
    expect(container.textContent).not.toContain('12.9716');
  });

  it.each([
    ['cancelled', { order_status: 'cancelled', rider_id: null }],
    ['delivered', { order_status: 'delivered', rider_id: null }],
    ['confirmed', { order_status: 'confirmed', rider_id: null }],
    ['out for delivery', { order_status: 'out_for_delivery', rider_id: null }],
    ['rider assigned', { order_status: 'ready', rider_id: 'rider-uuid-1' }],
    ['soft deleted', { order_status: 'ready', rider_id: null, deleted_at: '2026-12-21T09:00:00Z' }],
  ])('renders the unavailable state without PII for a %s order', async (_label, override) => {
    queryResult = { data: { ...ELIGIBLE_ORDER, ...override }, error: null };

    const { container } = await renderPage();

    expect(screen.getByText(UNAVAILABLE)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /copy/i })).not.toBeInTheDocument();
    expect(container.textContent).not.toContain('Jane Doe');
    expect(container.textContent).not.toContain('9876543210');
    expect(container.textContent).not.toContain('123 MG Road');
    expect(container.textContent).not.toContain('12.9716');
  });

  it('fails closed when the order is missing (including cross-tenant) or the lookup errors', async () => {
    queryResult = { data: null, error: null };
    let view = await renderPage();
    expect(screen.getByText(UNAVAILABLE)).toBeInTheDocument();
    view.unmount();

    queryResult = { data: null, error: { message: 'db down' } };
    view = await renderPage();
    expect(screen.getByText(UNAVAILABLE)).toBeInTheDocument();
    expect(view.container.textContent).not.toContain('Jane Doe');
  });
});
