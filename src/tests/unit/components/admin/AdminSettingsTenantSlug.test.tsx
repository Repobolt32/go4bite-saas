import { describe, it, expect } from 'vitest';
import { resolveSettingsTenantSlug } from '@/app/admin/settings/tenantSlug';

describe('resolveSettingsTenantSlug', () => {
  it('returns the resolved path tenant slug so settings forms build tenant-scoped links', () => {
    expect(
      resolveSettingsTenantSlug({
        ok: true,
        tenant: {
          id: 'tenant-a',
          slug: 'spice-garden',
          name: 'Spice Garden',
          status: 'active',
          timezone: 'Asia/Kolkata',
          currency: 'INR',
        },
      }),
    ).toBe('spice-garden');
  });

  it('omits the slug when the request tenant is invalid or unresolved (never apex)', () => {
    expect(resolveSettingsTenantSlug({ ok: false, error: 'Unknown restaurant' })).toBeUndefined();
    expect(resolveSettingsTenantSlug({ ok: true, tenant: null })).toBeUndefined();
  });
});
