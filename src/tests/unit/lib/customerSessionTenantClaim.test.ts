import { describe, it, expect, vi, beforeEach } from 'vitest';
import { jwtVerify } from 'jose';

const state = vi.hoisted(() => ({
  slug: null as string | null,
  tenantId: 'tenant-a',
  tenantFails: false,
  cookie: undefined as string | undefined,
}));

vi.mock('next/headers', () => ({
  headers: async () => new Headers(),
  cookies: async () => ({
    get: (name: string) =>
      name === 'customer_session' && state.cookie
        ? { name, value: state.cookie }
        : undefined,
  }),
}));

vi.mock('@/lib/supabaseAdmin', () => ({ supabaseAdmin: {} }));

vi.mock('@/lib/tenant', () => {
  class TenantResolutionError extends Error {
    constructor(message: string) {
      super(message);
      this.name = 'TenantResolutionError';
    }
  }
  return {
    TenantResolutionError,
    getTenantSlugFromHeaders: async () => state.slug,
    requireTenant: async () => {
      if (state.tenantFails) throw new TenantResolutionError('unavailable');
      return { id: state.tenantId, slug: state.slug };
    },
  };
});

import { signCustomerSession, verifyCustomerSession } from '@/lib/auth';
import { JWT_ISSUER, ROLE_AUDIENCE, getRoleSecret } from '@/lib/jwtSecrets';

async function decode(token: string) {
  const { payload } = await jwtVerify(token, getRoleSecret('customer'), {
    algorithms: ['HS256'],
    issuer: JWT_ISSUER,
    audience: ROLE_AUDIENCE.customer,
  });
  return payload;
}

describe('S4-05 customer session tenant claim', () => {
  beforeEach(() => {
    state.slug = null;
    state.tenantId = 'tenant-a';
    state.tenantFails = false;
    state.cookie = undefined;
  });

  it('signs the restaurant claim while keeping the existing order and phone claims', async () => {
    const payload = await decode(
      await signCustomerSession('9876543210', ['order-1'], true, 1800, 'tenant-a')
    );

    expect(payload.restaurant_id).toBe('tenant-a');
    expect(payload.phone).toBe('9876543210');
    expect(payload.orderIds).toEqual(['order-1']);
    expect(payload.phone_verified).toBe(true);
    expect(payload.role).toBe('customer');
  });

  it('omits the restaurant claim when no tenant is supplied (legacy apex mint)', async () => {
    const payload = await decode(await signCustomerSession('9876543210', ['order-1'], true));

    expect(payload).not.toHaveProperty('restaurant_id');
  });

  it('accepts a token whose restaurant claim equals the path tenant', async () => {
    state.slug = 'spice-garden';
    state.tenantId = 'tenant-a';
    state.cookie = await signCustomerSession('9876543210', ['order-1'], true, 1800, 'tenant-a');

    const result = await verifyCustomerSession();

    expect(result.success).toBe(true);
    expect(result.session?.tenantId).toBe('tenant-a');
    expect(result.session?.orderIds).toEqual(['order-1']);
    expect(result.session?.phoneVerified).toBe(true);
  });

  it('rejects the same token on another restaurant path', async () => {
    state.slug = 'pizza-place';
    state.tenantId = 'tenant-b';
    state.cookie = await signCustomerSession('9876543210', ['order-1'], true, 1800, 'tenant-a');

    expect(await verifyCustomerSession()).toEqual({ success: false, error: 'Unauthorized' });
  });

  it('rejects a token with no restaurant claim on a slug path', async () => {
    state.slug = 'spice-garden';
    state.tenantId = 'tenant-a';
    state.cookie = await signCustomerSession('9876543210', ['order-1'], true);

    expect(await verifyCustomerSession()).toEqual({ success: false, error: 'Unauthorized' });
  });

  it('fails closed when the path tenant cannot be resolved', async () => {
    state.slug = 'spice-garden';
    state.tenantFails = true;
    state.cookie = await signCustomerSession('9876543210', ['order-1'], true, 1800, 'tenant-a');

    expect(await verifyCustomerSession()).toEqual({ success: false, error: 'Unauthorized' });
  });

  it('keeps apex requests (no path tenant) working for legacy sessions', async () => {
    state.slug = null;
    state.cookie = await signCustomerSession('9876543210', ['order-1'], false);

    const result = await verifyCustomerSession();

    expect(result.success).toBe(true);
    expect(result.session?.tenantId).toBeNull();
    expect(result.session?.phoneVerified).toBe(false);
  });
});
