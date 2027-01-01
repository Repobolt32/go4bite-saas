import { describe, it, expect, vi } from 'vitest';
import { render } from '@testing-library/react';

const mocks = vi.hoisted(() => ({
  requireAdminSession: vi.fn().mockResolvedValue(undefined),
  getRestoCoordinatesFromDb: vi.fn().mockResolvedValue(null),
  resolveAuthTenant: vi.fn(),
  formsProps: [] as Array<Record<string, unknown>>,
}));

vi.mock('@/lib/adminGuard', () => ({
  requireAdminSession: mocks.requireAdminSession,
}));
vi.mock('@/lib/restoLocation', () => ({
  getRestoCoordinatesFromDb: mocks.getRestoCoordinatesFromDb,
}));
vi.mock('@/lib/authTenant', () => ({
  resolveAuthTenant: mocks.resolveAuthTenant,
}));
vi.mock('@/app/admin/settings/SettingsTabForms', () => ({
  default: (props: Record<string, unknown>) => {
    mocks.formsProps.push(props);
    return <div data-testid="settings-tab-forms" />;
  },
}));

import AdminSettingsPage from '@/app/admin/settings/page';

describe('AdminSettingsPage tenant slug wiring', () => {
  it('passes the resolved request tenant slug to the settings forms', async () => {
    mocks.formsProps.length = 0;
    mocks.resolveAuthTenant.mockResolvedValueOnce({
      ok: true,
      tenant: { id: 'tenant-a', slug: 'spice-garden', name: 'Spice Garden', status: 'active', timezone: 'Asia/Kolkata', currency: 'INR' },
    });

    const ui = await AdminSettingsPage({ searchParams: Promise.resolve({}) });
    render(ui);

    expect(mocks.resolveAuthTenant).toHaveBeenCalledTimes(1);
    expect(mocks.formsProps[0].tenantSlug).toBe('spice-garden');
  });

  it('omits tenantSlug when the request tenant is invalid or unresolved (never apex)', async () => {
    mocks.formsProps.length = 0;
    mocks.resolveAuthTenant.mockResolvedValueOnce({ ok: false, error: 'Unknown restaurant' });

    const ui = await AdminSettingsPage({ searchParams: Promise.resolve({}) });
    render(ui);

    expect(mocks.formsProps[0].tenantSlug).toBeUndefined();
  });
});
