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
  resolveRiderTenantId,
  resolveTenantBySlug,
  TenantResolutionError,
  TENANT_HEADER,
} from '@/lib/tenant';

const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_TENANT_ID = '22222222-2222-4222-8222-222222222222';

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

describe('resolveRiderTenantId — JWT tenant vs proxy path (P3)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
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

  it('returns the path tenant when the JWT membership matches it', async () => {
    await expect(resolveRiderTenantId(TENANT_ID)).resolves.toBe(TENANT_ID);
  });

  it('throws when the JWT tenant does not match the request path', async () => {
    await expect(resolveRiderTenantId(OTHER_TENANT_ID)).rejects.toBeInstanceOf(
      TenantResolutionError
    );
  });

  it('throws for an identity-only token (restaurantId null) on a tenant path', async () => {
    await expect(resolveRiderTenantId(null)).rejects.toBeInstanceOf(TenantResolutionError);
  });

  it('uses the JWT membership directly when there is no tenant path (apex/native)', async () => {
    mocks.mockGet.mockReturnValue(null);
    await expect(resolveRiderTenantId(TENANT_ID)).resolves.toBe(TENANT_ID);
    expect(mocks.mockFrom).not.toHaveBeenCalled();
  });

  it('rejects an identity-only token with no tenant path', async () => {
    mocks.mockGet.mockReturnValue(null);
    await expect(resolveRiderTenantId(null)).rejects.toBeInstanceOf(TenantResolutionError);
  });
});
