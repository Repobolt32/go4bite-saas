import { supabaseAdmin } from '@/lib/supabaseAdmin';
import OwnerDashboardClient from '@/components/owner/OwnerDashboardClient';
import { toOrderRecord } from '@/types/orders';
import { sanitizeOrderSearchQuery } from '@/lib/orderSearch';
import { requireAdminSession } from '@/lib/adminGuard';
import { getRequestTenant, type RequestTenant } from '@/lib/requestTenant';
import { readOwnerOrders } from '@/lib/ownerOrdersRead';
import {
  createEmptyCancelledOrdersPage,
  readCancelledOrders,
  type CancelledOrdersPage,
} from '@/lib/cancelledOrdersRead';
import { Suspense } from 'react';
import { RETURN_FORCE_CLOSE_MINUTES } from '@/lib/cancellation';

export const dynamic = 'force-dynamic';

async function loadOrdersPageData(
  requestTenant: RequestTenant,
  cleanQuery: string,
  cleanCancelledQuery: string,
  params: { page?: string; order?: string; orderId?: string },
): Promise<{
  orders: ReturnType<typeof toOrderRecord>[];
  cancelled: CancelledOrdersPage;
}> {
  // Fail closed: an unresolvable slug renders empty lists rather than leaking.
  if (requestTenant.kind === 'invalid') {
    return { orders: [], cancelled: createEmptyCancelledOrdersPage(cleanCancelledQuery) };
  }
  const tenantId = requestTenant.kind === 'path' ? requestTenant.tenant.id : null;

  const [activeRes, cancelledRes] = await Promise.all([
    readOwnerOrders(tenantId, { query: cleanQuery || undefined }),
    readCancelledOrders(tenantId, {
      query: cleanCancelledQuery || undefined,
      page: params.page,
      order: params.order,
      orderId: params.orderId,
    }),
  ]);

  if (cleanQuery && !activeRes.success) {
    console.error('Search error:', activeRes.error);
  }

  return {
    orders: (activeRes.success ? activeRes.data ?? [] : []).map(toOrderRecord),
    cancelled: cancelledRes.success
      ? cancelledRes.data
      : createEmptyCancelledOrdersPage(cleanCancelledQuery),
  };
}

export default async function AdminOrdersPage({
  searchParams,
}: {
  searchParams: Promise<{
    q?: string;
    cancelled_q?: string;
    view?: string;
    order?: string;
    orderId?: string;
    page?: string;
    start?: string;
    end?: string;
  }>;
}) {
  await requireAdminSession();

  const params = await searchParams;
  // Sanitize up-front: a query of only delimiters (e.g. "((") falls back to
  // the unfiltered list instead of a match-all ilike.%% clause.
  const cleanQuery = sanitizeOrderSearchQuery(params.q);
  const cleanCancelledQuery = sanitizeOrderSearchQuery(params.cancelled_q);

  // Spec D1: canonical delivery toggle lives in app_settings. Start it
  // concurrently with tenant resolution and the orders/cancelled reads after auth.
  const appSettingsPromise = Promise.resolve(
    supabaseAdmin
      .from('app_settings')
      .select('delivery_enabled')
      .eq('id', 'global')
      .single(),
  ).catch(() => undefined);

  const requestTenant = await getRequestTenant();
  const dataPromise = loadOrdersPageData(requestTenant, cleanQuery, cleanCancelledQuery, params).catch(
    () => ({ orders: [], cancelled: createEmptyCancelledOrdersPage(cleanCancelledQuery) }),
  );

  const [{ orders: initialOrders, cancelled: initialCancelledData }, appSettingsResult] =
    await Promise.all([dataPromise, appSettingsPromise]);

  const onlineStatus = appSettingsResult?.data?.delivery_enabled ?? true;

  return (
    <div className="space-y-8">
      {/* Suspense boundary: OwnerDashboardClient reads ?q= via useSearchParams */}
      <Suspense>
        <OwnerDashboardClient
          initialOrders={initialOrders}
          initialOnlineStatus={onlineStatus}
          initialCancelledData={initialCancelledData}
          returnForceCloseMinutes={RETURN_FORCE_CLOSE_MINUTES}
        />
      </Suspense>
    </div>
  );
}
