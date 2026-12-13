import { describe, it, expect, vi, beforeEach } from 'vitest';

const db = vi.hoisted(() => ({ from: vi.fn() }));
const tenantLookup = vi.hoisted(() => ({ resolveTenantBySlug: vi.fn() }));

vi.mock('@/lib/supabaseAdmin', () => ({ supabaseAdmin: { from: db.from } }));
vi.mock('@/lib/logger', () => ({
  logger: { log: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));
vi.mock('@/lib/tenant', () => ({
  resolveTenantBySlug: tenantLookup.resolveTenantBySlug,
}));

import { lookupWebhookOrder, resolveWebhookPathTenant } from '@/lib/webhookTenant';
import type { RazorpayWebhookEvent } from '@/lib/webhookHandlers';

type Lookup = { data: { restaurant_id?: string | null } | null; error: { message: string } | null };

function mockLookups(byColumn: Record<string, Lookup>): void {
  db.from.mockImplementation(() => ({
    select: () => ({
      eq: (column: string) => ({
        maybeSingle: async () => byColumn[column] ?? { data: null, error: null },
      }),
    }),
  }));
}

const captured = {
  event: 'payment.captured',
  payload: { payment: { entity: { id: 'pay_1', order_id: 'rzp_order_1' } } },
} as unknown as RazorpayWebhookEvent;

const refund = {
  event: 'refund.processed',
  payload: { refund: { entity: { id: 'rf_1', payment_id: 'pay_1' } } },
} as unknown as RazorpayWebhookEvent;

const activeTenant = {
  id: 'tenant-A',
  slug: 'spice-garden',
  name: 'Spice Garden',
  status: 'active' as const,
  timezone: 'Asia/Kolkata',
  currency: 'INR',
};

function headerSource(values: Record<string, string>): { get(name: string): string | null } {
  return { get: (name: string) => values[name] ?? null };
}

beforeEach(() => {
  db.from.mockReset();
  tenantLookup.resolveTenantBySlug.mockReset();
});

describe('resolveWebhookPathTenant', () => {
  it('resolves the active tenant from the proxy-set path header', async () => {
    tenantLookup.resolveTenantBySlug.mockResolvedValue(activeTenant);

    const tenant = await resolveWebhookPathTenant(
      headerSource({ 'x-go4bite-tenant': 'spice-garden' })
    );

    expect(tenant?.id).toBe('tenant-A');
    expect(tenantLookup.resolveTenantBySlug).toHaveBeenCalledWith('spice-garden');
  });

  it('normalizes the slug before lookup', async () => {
    tenantLookup.resolveTenantBySlug.mockResolvedValue(activeTenant);

    await resolveWebhookPathTenant(headerSource({ 'x-go4bite-tenant': '  Spice-Garden  ' }));

    expect(tenantLookup.resolveTenantBySlug).toHaveBeenCalledWith('spice-garden');
  });

  it('returns null when the header is absent (apex /api route)', async () => {
    await expect(resolveWebhookPathTenant(headerSource({}))).resolves.toBeNull();
    expect(tenantLookup.resolveTenantBySlug).not.toHaveBeenCalled();
  });

  it('returns null for a reserved or malformed slug', async () => {
    await expect(
      resolveWebhookPathTenant(headerSource({ 'x-go4bite-tenant': 'api' }))
    ).resolves.toBeNull();
    await expect(
      resolveWebhookPathTenant(headerSource({ 'x-go4bite-tenant': 'Not A Slug' }))
    ).resolves.toBeNull();
    expect(tenantLookup.resolveTenantBySlug).not.toHaveBeenCalled();
  });

  it('returns null for an unknown or inactive tenant', async () => {
    tenantLookup.resolveTenantBySlug.mockResolvedValueOnce(null);
    await expect(
      resolveWebhookPathTenant(headerSource({ 'x-go4bite-tenant': 'ghost' }))
    ).resolves.toBeNull();

    tenantLookup.resolveTenantBySlug.mockResolvedValueOnce({ ...activeTenant, status: 'suspended' });
    await expect(
      resolveWebhookPathTenant(headerSource({ 'x-go4bite-tenant': 'spice-garden' }))
    ).resolves.toBeNull();
  });
});

describe('lookupWebhookOrder', () => {
  it('classifies a payment order id as found with its tenant', async () => {
    mockLookups({ razorpay_order_id: { data: { restaurant_id: 'tenant-B' }, error: null } });

    await expect(lookupWebhookOrder(captured)).resolves.toEqual({
      kind: 'found',
      restaurantId: 'tenant-B',
    });
  });

  it('classifies a refund payment id as found with its tenant', async () => {
    mockLookups({ razorpay_payment_id: { data: { restaurant_id: 'tenant-A' }, error: null } });

    await expect(lookupWebhookOrder(refund)).resolves.toEqual({
      kind: 'found',
      restaurantId: 'tenant-A',
    });
  });

  it('falls back to the payment id when the order id is not stored', async () => {
    mockLookups({
      razorpay_order_id: { data: null, error: null },
      razorpay_payment_id: { data: { restaurant_id: 'tenant-A' }, error: null },
    });

    await expect(lookupWebhookOrder(captured)).resolves.toEqual({
      kind: 'found',
      restaurantId: 'tenant-A',
    });
  });

  it('classifies an unknown order as unknown', async () => {
    mockLookups({});
    await expect(lookupWebhookOrder(captured)).resolves.toEqual({ kind: 'unknown' });
  });

  it('classifies an order without a restaurant_id as unknown (inert)', async () => {
    mockLookups({
      razorpay_order_id: { data: { restaurant_id: null }, error: null },
      razorpay_payment_id: { data: { restaurant_id: null }, error: null },
    });
    await expect(lookupWebhookOrder(captured)).resolves.toEqual({ kind: 'unknown' });
  });

  it('classifies a lookup error as error (provider should retry)', async () => {
    mockLookups({
      razorpay_order_id: { data: null, error: { message: 'db down' } },
    });
    await expect(lookupWebhookOrder(captured)).resolves.toEqual({ kind: 'error' });
  });

  it('classifies events with no order reference as no_reference', async () => {
    const empty = { event: 'payment.captured', payload: {} } as unknown as RazorpayWebhookEvent;
    await expect(lookupWebhookOrder(empty)).resolves.toEqual({ kind: 'no_reference' });
    expect(db.from).not.toHaveBeenCalled();
  });
});
