import { supabaseAdmin } from '@/lib/supabaseAdmin';
import OwnerDashboardClient from '@/components/owner/OwnerDashboardClient';
import { toOrderRecord } from '@/types/orders';
import { Database } from '@/types/database.types';
import { sanitizeOrderSearchQuery, buildOrderSearchOrClause } from '@/lib/orderSearch';
import { requireAdminSession } from '@/lib/adminGuard';
import { resolveReadTenant } from '@/lib/requestTenant';
import { Suspense } from 'react';

export const dynamic = 'force-dynamic';

async function fetchInitialOrders(
  tenantId: string,
  cleanQuery: string,
): Promise<Database['public']['Tables']['orders']['Row'][]> {
  // Same clause the poll applies via getOrdersForOwner(): sanitized so
  // commas/parens in the input can't corrupt the PostgREST .or() filter.
  let queryBuilder = supabaseAdmin
    .from('orders')
    .select('*')
    .eq('restaurant_id', tenantId);
  if (cleanQuery) {
    queryBuilder = queryBuilder.or(buildOrderSearchOrClause(cleanQuery));
  }

  const { data, error } = await queryBuilder
    .order('created_at', { ascending: false })
    .limit(50);

  if (cleanQuery && error) console.error('Search error:', error);
  return data || [];
}

export default async function AdminOrdersPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string }>;
}) {
  await requireAdminSession();

  const params = await searchParams;
  // Sanitize up-front: a query of only delimiters (e.g. "((") falls back to
  // the unfiltered list instead of a match-all ilike.%% clause.
  const cleanQuery = sanitizeOrderSearchQuery(params.q);

  // Spec D1: canonical delivery toggle lives in app_settings. Start it
  // concurrently with tenant resolution and the orders query after auth.
  const appSettingsPromise = Promise.resolve(
    supabaseAdmin
      .from('app_settings')
      .select('delivery_enabled')
      .eq('id', 'global')
      .single(),
  ).catch(() => undefined);

  // Owner reads are per tenant. A request with no resolvable tenant (invalid
  // slug, or production apex without a configured deployment bridge) renders an
  // empty list rather than reading across tenants.
  const scope = await resolveReadTenant();
  const initialOrdersPromise = scope.ok
    ? fetchInitialOrders(scope.tenantId, cleanQuery)
    : Promise.resolve([]);
  initialOrdersPromise.catch(() => undefined);

  const initialOrders = await initialOrdersPromise;
  const appSettingsResult = await appSettingsPromise;

  const onlineStatus = appSettingsResult?.data?.delivery_enabled ?? true;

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
