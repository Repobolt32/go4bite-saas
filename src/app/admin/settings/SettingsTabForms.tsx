'use client';

import dynamic from 'next/dynamic';

function TabFormLoading() {
  return (
    <div
      role="status"
      aria-label="Loading settings form"
      className="h-64 rounded-2xl bg-white border border-slate-200 animate-pulse"
    />
  );
}

const RestaurantInfoForm = dynamic(() => import('@/components/admin/RestaurantInfoForm'), {
  loading: TabFormLoading,
});
const LocationSettingsForm = dynamic(() => import('@/components/admin/LocationSettingsForm'), {
  loading: TabFormLoading,
});
const OrderSettingsForm = dynamic(() => import('@/components/admin/OrderSettingsForm'), {
  loading: TabFormLoading,
});
const DeliverySettingsForm = dynamic(() => import('@/components/admin/DeliverySettingsForm'), {
  loading: TabFormLoading,
});
const PrinterSettingsTab = dynamic(() => import('@/components/admin/PrinterSettingsTab'), {
  loading: TabFormLoading,
});
const PaymentsSettingsForm = dynamic(() => import('@/components/admin/PaymentsSettingsForm'), {
  loading: TabFormLoading,
});
const ChangePasswordForm = dynamic(() => import('@/components/admin/ChangePasswordForm'), {
  loading: TabFormLoading,
});
const TotpSettings = dynamic(() => import('@/components/admin/TotpSettings'), {
  loading: TabFormLoading,
});

export type SettingsTab =
  | 'info'
  | 'orders'
  | 'payments'
  | 'password'
  | 'printer'
  | 'payout'
  | 'delivery'
  | 'security';

export default function SettingsTabForms({
  activeTab,
  coords,
  mapsApiKey,
  tenantSlug,
}: {
  activeTab: SettingsTab;
  coords: { lat: number; lng: number } | null;
  mapsApiKey?: string;
  tenantSlug?: string;
}) {
  if (activeTab === 'info') {
    return (
      <>
        <RestaurantInfoForm tenantSlug={tenantSlug} />
        <LocationSettingsForm initial={coords} apiKey={mapsApiKey} />
      </>
    );
  }
  if (activeTab === 'orders') return <OrderSettingsForm />;
  if (activeTab === 'delivery') return <DeliverySettingsForm />;
  if (activeTab === 'printer') return <PrinterSettingsTab />;
  if (activeTab === 'payments') return <PaymentsSettingsForm />;
  if (activeTab === 'password') return <ChangePasswordForm />;
  if (activeTab === 'security') return <TotpSettings />;
  // 'payout' is a static note rendered by the settings page itself.
  return null;
}
