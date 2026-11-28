import { describe, it, expect, beforeEach, vi } from 'vitest';

const hoisted = vi.hoisted(() => ({
  from: vi.fn(),
  fetchRoutePolyline: vi.fn(),
  getTenantCoordinates: vi.fn(),
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: { from: hoisted.from },
}));

vi.mock('@/app/actions/distanceActions', () => ({
  fetchRoutePolyline: hoisted.fetchRoutePolyline,
}));

vi.mock('@/lib/restoLocation', () => ({
  getTenantCoordinates: hoisted.getTenantCoordinates,
}));

import { ensureOrderRoutePolyline } from '@/lib/orderRoute';

interface ReadResult {
  data: { lat: number | null; lng: number | null; route_polyline: string | null } | null;
  error: { message: string } | null;
}

function ordersClient(readResult: ReadResult, updateResult: { error: { message: string } | null } = { error: null }) {
  const builder: Record<string, unknown> = {};
  builder.select = vi.fn(() => builder);
  builder.update = vi.fn(() => builder);
  builder.eq = vi.fn(() => builder);
  builder.maybeSingle = vi.fn(() => Promise.resolve(readResult));
  (builder as { then: (resolve: (v: { error: { message: string } | null }) => void) => void }).then = (resolve) =>
    resolve(updateResult);
  return builder as unknown as ReturnType<typeof hoisted.from>;
}

const ORDER_ID = '11111111-2222-3333-4444-555555555555';
const TENANT_A = 'aaaaaaaa-1111-4111-8111-111111111111';

describe('ensureOrderRoutePolyline', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    hoisted.getTenantCoordinates.mockResolvedValue({ lat: 24.7975, lng: 85.01 });
  });

  it('returns the stored polyline without calling Google when one already exists', async () => {
    hoisted.from.mockReturnValue(
      ordersClient({ data: { lat: 24.8, lng: 85.02, route_polyline: 'EXISTING' }, error: null }),
    );

    const result = await ensureOrderRoutePolyline(TENANT_A, ORDER_ID);

    expect(result).toBe('EXISTING');
    expect(hoisted.fetchRoutePolyline).not.toHaveBeenCalled();
  });

  it('scopes the order read to the tenant', async () => {
    const client = ordersClient({ data: { lat: 24.8, lng: 85.02, route_polyline: 'EXISTING' }, error: null });
    hoisted.from.mockReturnValue(client);

    await ensureOrderRoutePolyline(TENANT_A, ORDER_ID);

    expect(client.eq).toHaveBeenCalledWith('restaurant_id', TENANT_A);
    expect(client.eq).toHaveBeenCalledWith('id', ORDER_ID);
  });

  it('fetches and stores the polyline when the order has none', async () => {
    const client = ordersClient({ data: { lat: 24.8, lng: 85.02, route_polyline: null }, error: null });
    hoisted.from.mockReturnValue(client);
    hoisted.fetchRoutePolyline.mockResolvedValue('ENCODED_ROUTE');

    const result = await ensureOrderRoutePolyline(TENANT_A, ORDER_ID);

    expect(result).toBe('ENCODED_ROUTE');
    expect(hoisted.getTenantCoordinates).toHaveBeenCalledWith(TENANT_A);
    expect(hoisted.fetchRoutePolyline).toHaveBeenCalledWith(24.7975, 85.01, 24.8, 85.02);
    expect(client.update).toHaveBeenCalledWith({
      route_polyline: 'ENCODED_ROUTE',
      route_fetched_at: expect.any(String),
    });
  });

  it('returns null without storing when Google fails (fetch resolves null)', async () => {
    const client = ordersClient({ data: { lat: 24.8, lng: 85.02, route_polyline: null }, error: null });
    hoisted.from.mockReturnValue(client);
    hoisted.fetchRoutePolyline.mockResolvedValue(null);

    const result = await ensureOrderRoutePolyline(TENANT_A, ORDER_ID);

    expect(result).toBeNull();
    expect(client.update).not.toHaveBeenCalled();
  });

  it('returns null and never throws when the fetch throws', async () => {
    hoisted.from.mockReturnValue(
      ordersClient({ data: { lat: 24.8, lng: 85.02, route_polyline: null }, error: null }),
    );
    hoisted.fetchRoutePolyline.mockRejectedValue(new Error('google down'));

    const result = await ensureOrderRoutePolyline(TENANT_A, ORDER_ID);

    expect(result).toBeNull();
  });

  it('returns null without fetching when the order has no destination coordinates', async () => {
    hoisted.from.mockReturnValue(ordersClient({ data: { lat: null, lng: null, route_polyline: null }, error: null }));

    const result = await ensureOrderRoutePolyline(TENANT_A, ORDER_ID);

    expect(result).toBeNull();
    expect(hoisted.fetchRoutePolyline).not.toHaveBeenCalled();
  });

  it('returns null when the order read fails', async () => {
    hoisted.from.mockReturnValue(ordersClient({ data: null, error: { message: 'read boom' } }));

    const result = await ensureOrderRoutePolyline(TENANT_A, ORDER_ID);

    expect(result).toBeNull();
    expect(hoisted.fetchRoutePolyline).not.toHaveBeenCalled();
  });

  it('returns null when storing the polyline fails', async () => {
    hoisted.from.mockReturnValue(
      ordersClient(
        { data: { lat: 24.8, lng: 85.02, route_polyline: null }, error: null },
        { error: { message: 'update boom' } },
      ),
    );
    hoisted.fetchRoutePolyline.mockResolvedValue('ENCODED_ROUTE');

    const result = await ensureOrderRoutePolyline(TENANT_A, ORDER_ID);

    expect(result).toBeNull();
  });
});
