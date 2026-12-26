import { redirect } from 'next/navigation';
import { verifyCustomerSession } from '@/lib/auth';
import Header from '@/components/Header';
import Link from 'next/link';
import { ShoppingBag } from 'lucide-react';
import { getRecentOrdersForSession } from '@/app/actions/trackActions';
import RecentOrdersList from '@/components/track/RecentOrdersList';
import TrackRecoveryForm from '@/components/track/TrackRecoveryForm';
import { logger } from '@/lib/logger';
import {
  getRecoveryResendCooldownSeconds,
  isRecoveryOtpEnabled,
} from '@/lib/recoveryOtp';
import { getRequestTenant } from '@/lib/requestTenant';
import { getDeploymentTenantId } from '@/lib/razorpayCredentials';

export default async function TrackPage() {
  const requestTenant = await getRequestTenant();
  const trackBase =
    requestTenant.kind === 'path' ? `/${requestTenant.tenant.slug}/track` : '/track';

  const result = await verifyCustomerSession();
  if (result.success && (result.session?.orderIds.length ?? 0) > 0) {
    let orders: Awaited<ReturnType<typeof getRecentOrdersForSession>> = [];
    try {
      orders = await getRecentOrdersForSession();
    } catch (err) {
      logger.error('[TrackPage] getRecentOrdersForSession failed:', err);
      orders = [];
    }

    // Decide from the rows actually returned, not the signed order-ID count: a
    // session whose orders were deleted must fall through to recovery rather
    // than redirect to an empty "Recent Orders" page.
    if (orders.length > 0) {
      if (result.session?.phone) {
        redirect(`${trackBase}/${encodeURIComponent(result.session.phone)}`);
      }
      return (
        <div className="customer-type min-h-screen bg-gray-50 flex flex-col">
          <Header variant="light" />
          <RecentOrdersList orders={orders} />
        </div>
      );
    }
  }

  const recoveryEnabled = isRecoveryOtpEnabled();
  const tenantId = requestTenant.kind === 'path'
    ? requestTenant.tenant.id
    : requestTenant.kind === 'apex' && recoveryEnabled
      ? await getDeploymentTenantId().catch(() => null)
      : null;

  return (
    <div className="customer-type min-h-screen bg-gray-50 flex flex-col">
      <Header variant="light" />

      <main className="flex-1 flex flex-col items-center justify-center p-6 -mt-20">
        <div className="w-full max-w-md bg-white rounded-bento p-8 shadow-xl shadow-gray-200 border border-gray-100 text-center">
          <div className="w-16 h-16 bg-primary/10 rounded-2xl flex items-center justify-center mb-6 mx-auto">
            <ShoppingBag className="text-primary" size={32} />
          </div>

          <h1 className="font-heading text-2xl font-bold text-gray-900 mb-2">No orders to track yet</h1>
          <p className="text-gray-500 font-medium mb-8">
            When you place an order, you can follow its live status and delivery updates right here.
          </p>

          <Link
            href="/"
            className="w-full py-4 bg-primary text-white rounded-2xl font-bold flex items-center justify-center gap-2 shadow-xl shadow-primary/20 hover:opacity-95 transition-all"
          >
            Browse Menu
          </Link>

          <TrackRecoveryForm
            tenantId={tenantId}
            enabled={recoveryEnabled}
            resendCooldownSeconds={getRecoveryResendCooldownSeconds()}
          />

          <p className="mt-8 text-center text-xs font-bold text-gray-300 uppercase tracking-widest leading-relaxed">
            Real-time Updates • Live Delivery Status
          </p>
        </div>
      </main>
    </div>
  );
}
