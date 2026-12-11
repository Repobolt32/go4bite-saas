import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { toOrderRecord, type OrderRecord } from '@/types/orders';
import CancelledOrdersClient from '@/components/admin/CancelledOrdersClient';
import { requireAdminSession } from '@/lib/adminGuard';
import { resolveOrderTenantId } from '@/lib/requestTenant';

export const dynamic = 'force-dynamic';

export async function getCancelledOrdersPageData(): Promise<{
  orders: OrderRecord[];
  returnMap: Record<string, { order_id: string; status: string; handed_back_at: string | null }>;
}> {
  // Fail closed: a request that resolves no tenant sees no cancelled orders.
  const tenantId = (await resolveOrderTenantId()) ?? '';
  const [cancelledOrdersRes, returnStatus] = await Promise.all([
    supabaseAdmin
      .from('orders')
      .select('*')
      .eq('restaurant_id', tenantId)
      .eq('order_status', 'cancelled')
      .is('deleted_at', null)
      .order('created_at', { ascending: false })
      .limit(100),
    supabaseAdmin
      .from('order_returns')
      .select('order_id, status, handed_back_at')
      .eq('restaurant_id', tenantId),
  ]);

  if (cancelledOrdersRes.error) {
    console.error('Error fetching cancelled orders:', cancelledOrdersRes.error);
  }

  if (returnStatus.error) {
    console.error('Error fetching return statuses:', returnStatus.error);
  }

  const normalizedOrders = (cancelledOrdersRes.data || []).map(toOrderRecord);
  const returnMap = Object.fromEntries(
    ((returnStatus.data as Array<{ order_id: string; status: string; handed_back_at: string | null }> | null) ?? []).map((r) => [r.order_id, r])
  );

  return { orders: normalizedOrders, returnMap };
}

export default async function AdminCancelledOrdersPage() {
  await requireAdminSession();

  const { orders, returnMap } = await getCancelledOrdersPageData();

  return (
    <div className="space-y-8">
      <CancelledOrdersClient initialOrders={orders} returnMap={returnMap} />
    </div>
  );
}
