import { requireTenantId } from '@/lib/tenant';
import { tenantDb } from '@/lib/tenantDb';
import { toOrderRecord } from '@/types/orders';
import { Database } from '@/types/database.types';
import CancelledOrdersClient from '@/components/admin/CancelledOrdersClient';

type OrdersRow = Database['public']['Tables']['orders']['Row'];
type OrderReturnRow = { order_id: string; status: string; handed_back_at: string | null };

export const dynamic = 'force-dynamic';

export default async function AdminCancelledOrdersPage() {
  const tenantId = await requireTenantId();
  const [cancelledOrdersRes, returnStatus] = await Promise.all([
    tenantDb(tenantId).select('orders').eq('order_status', 'cancelled').is('deleted_at', null).order('created_at', { ascending: false }).overrideTypes<OrdersRow[], { merge: false }>(),
    tenantDb(tenantId).select('order_returns', 'order_id, status, handed_back_at').overrideTypes<OrderReturnRow[], { merge: false }>(),
  ]);

  if (cancelledOrdersRes.error) {
    console.error('Error fetching cancelled orders:', cancelledOrdersRes.error);
  }

  if (returnStatus.error) {
    console.error('Error fetching return statuses:', returnStatus.error);
  }

  const normalizedOrders = (cancelledOrdersRes.data || []).map(toOrderRecord);
  const returnMap = Object.fromEntries(
    (returnStatus.data ?? []).map((r) => [r.order_id, r])
  );

  return (
    <div className="space-y-8">
      <CancelledOrdersClient initialOrders={normalizedOrders} returnMap={returnMap} />
    </div>
  );
}
