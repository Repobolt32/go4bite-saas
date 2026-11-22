import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { requireTenantId } from '@/lib/tenant';
import { tenantDb } from '@/lib/tenantDb';
import OwnerDashboardClient from '@/components/owner/OwnerDashboardClient';
import { toOrderRecord } from '@/types/orders';
import { Database } from '@/types/database.types';
import { sanitizeOrderSearchQuery, buildOrderSearchOrClause } from '@/lib/orderSearch';
import { verifyAdminSession } from '@/lib/auth';
import { Suspense } from 'react';

export const dynamic = 'force-dynamic';

type OrdersRow = Database['public']['Tables']['orders']['Row'];

export default async function AdminOrdersPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string }>;
}) {
  const auth = await verifyAdminSession();
  if (!auth.success) {
    return (
      <div className="p-8 bg-red-50 text-red-500 rounded-2xl border border-red-100">
        <h2 className="font-bold mb-2">Access Denied</h2>
        <p>You must be logged in as an admin to view this page.</p>
      </div>
    );
  }

  const tenantId = await requireTenantId();
  const params = await searchParams;
  // Sanitize up-front: a query of only delimiters (e.g. "((") falls back to
  // the unfiltered list instead of a match-all ilike.%% clause.
  const cleanQuery = sanitizeOrderSearchQuery(params.q);

  let initialOrders: Database['public']['Tables']['orders']['Row'][] = [];

  if (cleanQuery) {
    // Same clause the poll applies via getOrdersForOwner(): sanitized so
    // commas/parens in the input can't corrupt the PostgREST .or() filter.
    const { data: searchResults, error } = await tenantDb(tenantId)
      .select('orders')
      .or(buildOrderSearchOrClause(cleanQuery))
      .order('created_at', { ascending: false })
      .limit(50)
      .overrideTypes<OrdersRow[], { merge: false }>();

  initialOrders = searchResults || [];
    if (error) console.error('Search error:', error);
  } else {
    const { data: recentOrders } = await tenantDb(tenantId)
      .select('orders')
      .order('created_at', { ascending: false })
      .limit(50)
      .overrideTypes<OrdersRow[], { merge: false }>();

    initialOrders = recentOrders || [];
  }

  // Spec D1: canonical delivery toggle lives in app_settings.
  const { data: appSettings } = await supabaseAdmin
    .from('app_settings')
    .select('delivery_enabled')
    .eq('id', 'global')
    .single();

  const onlineStatus = appSettings?.delivery_enabled ?? true;

  return (
    <div className="space-y-8">
      {/* Suspense boundary: OwnerDashboardClient reads ?q= via useSearchParams */}
      <Suspense>
        <OwnerDashboardClient
          initialOrders={(initialOrders ?? []).map(toOrderRecord)}
          initialOnlineStatus={onlineStatus}
        />
      </Suspense>
    </div>
  );
}
