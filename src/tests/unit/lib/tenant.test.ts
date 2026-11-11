import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  mockGet: vi.fn(),
  mockFrom: vi.fn(),
  mockSelect: vi.fn(),
  mockEq: vi.fn(),
  mockMaybeSingle: vi.fn(),
}));

vi.mock('next/headers', () => ({
  headers: vi.fn(async () => ({ get: mocks.mockGet })),
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: { from: mocks.mockFrom },
}));

import {
  getTenantSlugFromHeaders,
  requireTenant,
  resolveBridgeTenant,
  resolveTenantBySlug,
  TenantResolutionError,
  TENANT_HEADER,
} from '@/lib/tenant';

const TENANT_ID = '11111111-1111-4111-8111-111111111111';

function tenantRow(overrides: Record<string, unknown> = {}) {
  return {
    id: TENANT_ID,
    name: 'Test Kitchen',
    slug: 'resto-a',
    status: 'active',
    timezone: 'Asia/Kolkata',
    currency: 'INR',
    ...overrides,
  };
}

describe('tenant resolution', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.NEXT_PUBLIC_RESTO_ID;
    mocks.mockGet.mockReturnValue('resto-a');
    const chain = {
      select: mocks.mockSelect,
      eq: mocks.mockEq,
      maybeSingle: mocks.mockMaybeSingle,
    };
    mocks.mockFrom.mockReturnValue(chain);
    mocks.mockSelect.mockReturnValue(chain);
    mocks.mockEq.mockReturnValue(chain);
    mocks.mockMaybeSingle.mockResolvedValue({ data: tenantRow(), error: null });
  });

  it('reads the slug the proxy set', async () => {
    await expect(getTenantSlugFromHeaders()).resolves.toBe('resto-a');
    expect(mocks.mockGet).toHaveBeenCalledWith(TENANT_HEADER);
  });

  it('rejects malformed header values', async () => {
    mocks.mockGet.mockReturnValue('Bad_Slug!');
    await expect(getTenantSlugFromHeaders()).resolves.toBeNull();
  });

  it('resolves the tenant row by slug', async () => {
    const tenant = await resolveTenantBySlug('resto-a');
    expect(mocks.mockFrom).toHaveBeenCalledWith('restaurants');
    expect(mocks.mockEq).toHaveBeenCalledWith('slug', 'resto-a');
    expect(tenant).toMatchObject({ id: TENANT_ID, slug: 'resto-a', status: 'active' });
  });

  it('returns null for an unknown slug', async () => {
    mocks.mockMaybeSingle.mockResolvedValue({ data: null, error: null });
    await expect(resolveTenantBySlug('resto-a')).resolves.toBeNull();
  });

  it('throws when the header is missing', async () => {
    mocks.mockGet.mockReturnValue(null);
    await expect(requireTenant()).rejects.toBeInstanceOf(TenantResolutionError);
  });

  it('throws when the tenant is suspended', async () => {
    mocks.mockMaybeSingle.mockResolvedValue({
      data: tenantRow({ status: 'suspended' }),
      error: null,
    });
    await expect(requireTenant()).rejects.toBeInstanceOf(TenantResolutionError);
  });

  it('resolves the legacy bridge tenant from NEXT_PUBLIC_RESTO_ID', async () => {
    process.env.NEXT_PUBLIC_RESTO_ID = 'legacy-deployment-id';
    await resolveBridgeTenant();
    expect(mocks.mockEq).toHaveBeenCalledWith('restaurant_id', 'legacy-deployment-id');
  });
});
