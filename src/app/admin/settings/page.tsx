import { requireAdminSession } from '@/lib/adminGuard';
import ChangePasswordForm from '@/components/admin/ChangePasswordForm';
import PaymentsSettingsForm from '@/components/admin/PaymentsSettingsForm';
import RestaurantInfoForm from '@/components/admin/RestaurantInfoForm';
import LocationSettingsForm from '@/components/admin/LocationSettingsForm';
import { getRestoCoordinatesFromDb, getTenantCoordinatesFromDb } from '@/lib/restoLocation';
import { resolveRequestTenant } from '@/lib/tenant';
import PrinterSettingsTab from '@/components/admin/PrinterSettingsTab';
import OrderSettingsForm from '@/components/admin/OrderSettingsForm';
import PayoutSettingsForm from '@/components/admin/PayoutSettingsForm';
import DeliverySettingsForm from '@/components/admin/DeliverySettingsForm';
import TotpSettings from '@/components/admin/TotpSettings';
import Link from 'next/link';
import { Info, CreditCard, Lock, Printer, Timer, IndianRupee, Truck, Shield } from 'lucide-react';

export const dynamic = 'force-dynamic';

export default async function AdminSettingsPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string }>;
}) {
  await requireAdminSession();

  // S1-02: show the path tenant's location; the legacy row is the apex fallback.
  const tenant = await resolveRequestTenant().catch(() => null);
  const tenantCoords = tenant
    ? await getTenantCoordinatesFromDb(tenant.id).catch(() => null)
    : null;
  const coords = tenantCoords ?? await getRestoCoordinatesFromDb().catch(() => null);
  const params = await searchParams;
  const raw = params.tab;
  const activeTab = (['info', 'orders', 'payments', 'password', 'printer', 'payout', 'delivery', 'security'].includes(raw as string) ? raw : 'info') as
    | 'info'
    | 'orders'
    | 'payments'
    | 'password'
    | 'printer'
    | 'payout'
    | 'delivery'
    | 'security';

  return (
    <div className="space-y-8">
      <div>
        <h1 className="font-heading text-3xl font-bold tracking-tight text-slate-900">Settings</h1>
        <p className="text-slate-500 font-medium tracking-wide">Manage your owner account.</p>
      </div>

      <nav aria-label="Settings sections" className="flex flex-wrap gap-3">
        <Link
          href="/admin/settings?tab=info"
          aria-current={activeTab === 'info' ? 'page' : undefined}
          className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-xl font-bold text-sm transition-all ${
            activeTab === 'info'
              ? 'bg-primary text-white shadow-xl shadow-primary/20'
              : 'bg-white border border-slate-200 text-slate-500 hover:text-slate-900'
          }`}
        >
          <Info size={16} />
          Information
        </Link>
        <Link
          href="/admin/settings?tab=orders"
          aria-current={activeTab === 'orders' ? 'page' : undefined}
          className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-xl font-bold text-sm transition-all ${
            activeTab === 'orders'
              ? 'bg-primary text-white shadow-xl shadow-primary/20'
              : 'bg-white border border-slate-200 text-slate-500 hover:text-slate-900'
          }`}
        >
          <Timer size={16} />
          Order handling
        </Link>
        <Link
          href="/admin/settings?tab=payout"
          aria-current={activeTab === 'payout' ? 'page' : undefined}
          className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-xl font-bold text-sm transition-all ${
            activeTab === 'payout'
              ? 'bg-primary text-white shadow-xl shadow-primary/20'
              : 'bg-white border border-slate-200 text-slate-500 hover:text-slate-900'
          }`}
        >
          <IndianRupee size={16} />
          Rider payout
        </Link>
        <Link
          href="/admin/settings?tab=delivery"
          aria-current={activeTab === 'delivery' ? 'page' : undefined}
          className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-xl font-bold text-sm transition-all ${
            activeTab === 'delivery'
              ? 'bg-primary text-white shadow-xl shadow-primary/20'
              : 'bg-white border border-slate-200 text-slate-500 hover:text-slate-900'
          }`}
        >
          <Truck size={16} />
          Delivery &amp; fees
        </Link>
        <Link
          href="/admin/settings?tab=payments"
          aria-current={activeTab === 'payments' ? 'page' : undefined}
          className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-xl font-bold text-sm transition-all ${
            activeTab === 'payments'
              ? 'bg-primary text-white shadow-xl shadow-primary/20'
              : 'bg-white border border-slate-200 text-slate-500 hover:text-slate-900'
          }`}
        >
          <CreditCard size={16} />
          Payment setup
        </Link>
        <Link
          href="/admin/settings?tab=printer"
          aria-current={activeTab === 'printer' ? 'page' : undefined}
          className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-xl font-bold text-sm transition-all ${
            activeTab === 'printer'
              ? 'bg-primary text-white shadow-xl shadow-primary/20'
              : 'bg-white border border-slate-200 text-slate-500 hover:text-slate-900'
          }`}
        >
          <Printer size={16} />
          Printer setup
        </Link>
        <Link
          href="/admin/settings?tab=password"
          aria-current={activeTab === 'password' ? 'page' : undefined}
          className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-xl font-bold text-sm transition-all ${
            activeTab === 'password'
              ? 'bg-primary text-white shadow-xl shadow-primary/20'
              : 'bg-white border border-slate-200 text-slate-500 hover:text-slate-900'
          }`}
        >
          <Lock size={16} />
          Change Password
        </Link>
        <Link
          href="/admin/settings?tab=security"
          aria-current={activeTab === 'security' ? 'page' : undefined}
          className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-xl font-bold text-sm transition-all ${
            activeTab === 'security'
              ? 'bg-primary text-white shadow-xl shadow-primary/20'
              : 'bg-white border border-slate-200 text-slate-500 hover:text-slate-900'
          }`}
        >
          <Shield size={16} />
          Security
        </Link>
      </nav>

      <div className="h-px bg-slate-200" />

      {activeTab === 'info' && (
        <>
          <RestaurantInfoForm />
          <LocationSettingsForm initial={coords} apiKey={process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY} />
        </>
      )}
      {activeTab === 'orders' && <OrderSettingsForm />}
      {activeTab === 'payout' && <PayoutSettingsForm />}
      {activeTab === 'delivery' && <DeliverySettingsForm />}
      {activeTab === 'printer' && <PrinterSettingsTab />}
      {activeTab === 'payments' && <PaymentsSettingsForm />}
      {activeTab === 'password' && <ChangePasswordForm />}
      {activeTab === 'security' && <TotpSettings />}
    </div>
  );
}
