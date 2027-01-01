import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

const mocks = vi.hoisted(() => ({
  loaded: [] as string[],
  restaurantInfoProps: [] as Array<Record<string, unknown>>,
  resolveAuthTenant: vi.fn().mockResolvedValue({ ok: true, tenant: null }),
}));

vi.mock('next/navigation', () => ({
  redirect: vi.fn(),
}));

vi.mock('@/lib/adminGuard', () => ({
  requireAdminSession: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@/lib/restoLocation', () => ({
  getRestoCoordinatesFromDb: vi.fn().mockResolvedValue({ lat: 24.8, lng: 85.0 }),
}));

vi.mock('@/lib/authTenant', () => ({
  resolveAuthTenant: mocks.resolveAuthTenant,
}));

vi.mock('@/components/admin/RestaurantInfoForm', () => {
  mocks.loaded.push('RestaurantInfoForm');
  return {
    default: (props: Record<string, unknown>) => {
      mocks.restaurantInfoProps.push(props);
      return <div data-testid="restaurant-info-form" />;
    },
  };
});
vi.mock('@/components/admin/LocationSettingsForm', () => {
  mocks.loaded.push('LocationSettingsForm');
  return { default: () => <div data-testid="location-settings-form" /> };
});
vi.mock('@/components/admin/OrderSettingsForm', () => {
  mocks.loaded.push('OrderSettingsForm');
  return { default: () => <div data-testid="order-settings-form" /> };
});
vi.mock('@/components/admin/DeliverySettingsForm', () => {
  mocks.loaded.push('DeliverySettingsForm');
  return { default: () => <div data-testid="delivery-settings-form" /> };
});
vi.mock('@/components/admin/PrinterSettingsTab', () => {
  mocks.loaded.push('PrinterSettingsTab');
  return { default: () => <div data-testid="printer-settings-tab" /> };
});
vi.mock('@/components/admin/PaymentsSettingsForm', () => {
  mocks.loaded.push('PaymentsSettingsForm');
  return { default: () => <div data-testid="payments-settings-form" /> };
});
vi.mock('@/components/admin/ChangePasswordForm', () => {
  mocks.loaded.push('ChangePasswordForm');
  return { default: () => <div data-testid="change-password-form" /> };
});
vi.mock('@/components/admin/TotpSettings', () => {
  mocks.loaded.push('TotpSettings');
  return { default: () => <div data-testid="totp-settings" /> };
});

import AdminSettingsPage from '@/app/admin/settings/page';

describe('AdminSettingsPage lazy tab forms', () => {
  beforeEach(() => {
    mocks.loaded.length = 0;
    mocks.restaurantInfoProps.length = 0;
  });

  afterEach(() => {
    cleanup();
  });

  it('downloads only the active tab forms on first render and loads each newly selected tab on demand', async () => {
    expect(mocks.loaded).toEqual([]);

    const infoUi = await AdminSettingsPage({ searchParams: Promise.resolve({}) });
    const { rerender } = render(infoUi);

    expect(await screen.findByTestId('restaurant-info-form')).toBeInTheDocument();
    expect(await screen.findByTestId('location-settings-form')).toBeInTheDocument();
    expect(mocks.loaded).toEqual(['RestaurantInfoForm', 'LocationSettingsForm']);
    expect(screen.queryByTestId('order-settings-form')).not.toBeInTheDocument();
    expect(screen.queryByTestId('totp-settings')).not.toBeInTheDocument();

    const ordersUi = await AdminSettingsPage({ searchParams: Promise.resolve({ tab: 'orders' }) });
    rerender(ordersUi);

    expect(await screen.findByTestId('order-settings-form')).toBeInTheDocument();
    expect(mocks.loaded).toEqual([
      'RestaurantInfoForm',
      'LocationSettingsForm',
      'OrderSettingsForm',
    ]);
    expect(screen.queryByTestId('restaurant-info-form')).not.toBeInTheDocument();
    expect(screen.queryByTestId('totp-settings')).not.toBeInTheDocument();

    const securityUi = await AdminSettingsPage({ searchParams: Promise.resolve({ tab: 'security' }) });
    rerender(securityUi);

    expect(await screen.findByTestId('totp-settings')).toBeInTheDocument();
    expect(mocks.loaded).toEqual([
      'RestaurantInfoForm',
      'LocationSettingsForm',
      'OrderSettingsForm',
      'TotpSettings',
    ]);
    expect(screen.queryByTestId('order-settings-form')).not.toBeInTheDocument();
    expect(screen.queryByTestId('delivery-settings-form')).not.toBeInTheDocument();
    expect(screen.queryByTestId('printer-settings-tab')).not.toBeInTheDocument();
    expect(screen.queryByTestId('payments-settings-form')).not.toBeInTheDocument();
    expect(screen.queryByTestId('change-password-form')).not.toBeInTheDocument();

    // The payout tab is a static note rendered by the page itself — no form chunk loads.
    const payoutUi = await AdminSettingsPage({ searchParams: Promise.resolve({ tab: 'payout' }) });
    rerender(payoutUi);
    expect(await screen.findByRole('heading', { name: 'Rider payout' })).toBeInTheDocument();
    expect(mocks.loaded).toEqual([
      'RestaurantInfoForm',
      'LocationSettingsForm',
      'OrderSettingsForm',
      'TotpSettings',
    ]);
    expect(screen.queryByTestId('totp-settings')).not.toBeInTheDocument();
  });

  it('passes the resolved request tenant slug to the settings forms', async () => {
    mocks.resolveAuthTenant.mockResolvedValueOnce({
      ok: true,
      tenant: {
        id: 'tenant-a',
        slug: 'spice-garden',
        name: 'Spice Garden',
        status: 'active',
        timezone: 'Asia/Kolkata',
        currency: 'INR',
      },
    });

    const ui = await AdminSettingsPage({ searchParams: Promise.resolve({}) });
    render(ui);

    expect(await screen.findByTestId('restaurant-info-form')).toBeInTheDocument();
    expect(mocks.resolveAuthTenant).toHaveBeenCalledTimes(1);
    expect(mocks.restaurantInfoProps[0]?.tenantSlug).toBe('spice-garden');
  });

  it('omits tenantSlug when the request tenant is invalid or unresolved (never apex)', async () => {
    mocks.resolveAuthTenant.mockResolvedValueOnce({ ok: false, error: 'Unknown restaurant' });

    const ui = await AdminSettingsPage({ searchParams: Promise.resolve({}) });
    render(ui);

    expect(await screen.findByTestId('restaurant-info-form')).toBeInTheDocument();
    expect(mocks.restaurantInfoProps[0]?.tenantSlug).toBeUndefined();
  });

  it('omits tenantSlug on apex requests with no bridged tenant', async () => {
    mocks.resolveAuthTenant.mockResolvedValueOnce({ ok: true, tenant: null });

    const ui = await AdminSettingsPage({ searchParams: Promise.resolve({}) });
    render(ui);

    expect(await screen.findByTestId('restaurant-info-form')).toBeInTheDocument();
    expect(mocks.restaurantInfoProps[0]?.tenantSlug).toBeUndefined();
  });
});
