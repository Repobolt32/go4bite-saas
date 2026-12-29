import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => {
  class TenantResolutionError extends Error {}
  class PaymentTenantError extends Error {}
  return {
    getTenantSlugFromHeaders: vi.fn(),
    requireTenant: vi.fn(),
    getDeploymentTenantId: vi.fn(),
    TenantResolutionError,
    PaymentTenantError,
  };
});

vi.mock('@/lib/tenant', () => ({
  getTenantSlugFromHeaders: mocks.getTenantSlugFromHeaders,
  requireTenant: mocks.requireTenant,
  TenantResolutionError: mocks.TenantResolutionError,
}));

vi.mock('@/lib/razorpayCredentials', () => ({
  getDeploymentTenantId: mocks.getDeploymentTenantId,
  PaymentTenantError: mocks.PaymentTenantError,
}));

import { resolveOrderTenant, resolveReadTenant } from '@/lib/requestTenant';

const TENANT = {
  id: 'tenant-1',
  slug: 'demo',
  name: 'Demo',
  status: 'active',
  timezone: 'Asia/Kolkata',
  currency: 'INR',
};

describe('resolveReadTenant (S5-01 fail-closed admin/owner read tenant)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getTenantSlugFromHeaders.mockResolvedValue(null);
    mocks.requireTenant.mockResolvedValue(TENANT);
    mocks.getDeploymentTenantId.mockResolvedValue(null);
  });

  it('resolves the path tenant for a slug-routed request without consulting the bridge', async () => {
    mocks.getTenantSlugFromHeaders.mockResolvedValue('demo');

    const res = await resolveReadTenant();

    expect(res).toEqual({ ok: true, tenantId: 'tenant-1', source: 'path' });
    expect(mocks.getDeploymentTenantId).not.toHaveBeenCalled();
  });

  it('resolves the configured deployment bridge tenant for apex requests', async () => {
    mocks.getDeploymentTenantId.mockResolvedValue('bridge-tenant');

    const res = await resolveReadTenant();

    expect(res).toEqual({ ok: true, tenantId: 'bridge-tenant', source: 'bridge' });
    expect(mocks.getTenantSlugFromHeaders).toHaveBeenCalledTimes(1);
  });

  it('fails closed on apex when no bridge tenant is configured', async () => {
    mocks.getDeploymentTenantId.mockResolvedValue(null);

    const res = await resolveReadTenant();

    expect(res).toEqual({
      ok: false,
      kind: 'no-bridge-tenant',
      error: 'Unknown restaurant',
    });
  });

  it('fails closed on an invalid slug and never falls back to the bridge', async () => {
    mocks.getTenantSlugFromHeaders.mockResolvedValue('missing');
    mocks.requireTenant.mockRejectedValue(new mocks.TenantResolutionError('Unknown restaurant'));
    mocks.getDeploymentTenantId.mockResolvedValue('bridge-tenant');

    const res = await resolveReadTenant();

    expect(res).toEqual({
      ok: false,
      kind: 'invalid-slug',
      error: 'Unknown restaurant',
    });
    expect(mocks.getDeploymentTenantId).not.toHaveBeenCalled();
  });

  it('fails closed when the bridge is misconfigured and throws', async () => {
    mocks.getDeploymentTenantId.mockRejectedValue(
      new Error('NEXT_PUBLIC_RESTO_ID=ghost has no matching restaurants row'),
    );

    const res = await resolveReadTenant();

    expect(res).toEqual({
      ok: false,
      kind: 'bridge-error',
      error: 'Unknown restaurant',
    });
  });

  it('treats a request with no request scope as apex and uses the bridge', async () => {
    mocks.getTenantSlugFromHeaders.mockRejectedValue(new Error('no request scope'));
    mocks.getDeploymentTenantId.mockResolvedValue('bridge-tenant');

    const res = await resolveReadTenant();

    expect(res).toEqual({ ok: true, tenantId: 'bridge-tenant', source: 'bridge' });
  });
});

describe('resolveOrderTenant (unchanged behaviour)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getTenantSlugFromHeaders.mockResolvedValue(null);
    mocks.requireTenant.mockResolvedValue(TENANT);
    mocks.getDeploymentTenantId.mockResolvedValue(null);
  });

  it('returns the path tenant source', async () => {
    mocks.getTenantSlugFromHeaders.mockResolvedValue('demo');

    await expect(resolveOrderTenant()).resolves.toEqual({
      tenantId: 'tenant-1',
      source: 'path',
    });
  });

  it('returns the bridge source on apex', async () => {
    mocks.getDeploymentTenantId.mockResolvedValue('bridge-tenant');

    await expect(resolveOrderTenant()).resolves.toEqual({
      tenantId: 'bridge-tenant',
      source: 'bridge',
    });
  });

  it('returns null on apex without a bridge tenant', async () => {
    await expect(resolveOrderTenant()).resolves.toBeNull();
  });

  it('throws on an invalid slug', async () => {
    mocks.getTenantSlugFromHeaders.mockResolvedValue('missing');
    mocks.requireTenant.mockRejectedValue(new mocks.TenantResolutionError('Unknown restaurant'));

    await expect(resolveOrderTenant()).rejects.toThrow('Unknown restaurant');
  });

  it('propagates bridge configuration errors', async () => {
    mocks.getDeploymentTenantId.mockRejectedValue(new Error('bridge misconfigured'));

    await expect(resolveOrderTenant()).rejects.toThrow('bridge misconfigured');
  });
});
