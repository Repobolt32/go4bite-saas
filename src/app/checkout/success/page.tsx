import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { isValidUUID } from '@/lib/validation';
import SuccessContent from './SuccessContent';

export const dynamic = 'force-dynamic';

export default async function SuccessPage({
  searchParams,
}: {
  searchParams: Promise<{ order_id?: string }>;
}) {
  const { order_id } = await searchParams;
  const validOrderId = order_id && isValidUUID(order_id) ? order_id : null;

  let refundPending = false;
  if (validOrderId) {
    const { data } = await supabaseAdmin
      .from('orders')
      .select('order_status, payment_status')
      .eq('id', validOrderId)
      .maybeSingle();
    const order = data as { order_status?: string | null; payment_status?: string | null } | null;
    refundPending =
      !!order &&
      (order.order_status === 'cancelled' ||
        ['requires_refund', 'refund_processing', 'refunded'].includes(order.payment_status ?? ''));
  }

  return <SuccessContent orderId={validOrderId} refundPending={refundPending} />;
}
