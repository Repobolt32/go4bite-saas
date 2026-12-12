import { loadCancellationPolicy } from '@/lib/orderSettings';
import { logger } from '@/lib/logger';
import { tenantDb } from '@/lib/tenantDb';
import {
  computeUnreachableMoney,
  normalizeReportKind,
  resolveReturnClockStart,
  shouldSetPrepaidOnly,
  type UnreachableReportKind,
} from '@/lib/unreachable';

export type UnreachableResolution = 'cancelled' | 'owner_resolved';

export interface ResolveUnreachableInput {
  tenantId: string;
  orderId: string;
  /** Rider id for rider/system paths; null for an owner manual resolution. */
  riderId: string | null;
  actor: string;
  resolution: UnreachableResolution;
  reportKind: UnreachableReportKind;
  note?: string | null;
  /** False only for the owner's manual escape hatch when GPS could not report. */
  requireReport: boolean;
  now?: Date;
}

export interface ResolveUnreachableResult {
  success: boolean;
  outcome?: 'cancelled' | 'stale' | 'not_found' | 'no_report' | 'invalid_resolution';
  data?: {
    reportId: string | null;
    returnId: string | null;
    refundAmount: number;
    riderEarning: number;
    paymentMethod: string | null;
  };
  error?: string;
}

interface UnreachableOrderRow {
  id: string;
  restaurant_id: string | null;
  order_status: string | null;
  payment_method: string | null;
  payment_status: string | null;
  rider_id: string | null;
  batch_id: string | null;
  batch_index: number | null;
  items: Array<{ price?: number | null; quantity?: number | null }> | null;
  discount_amount: number | string | null;
  delivery_fee: number | string | null;
  total_amount: number | string | null;
  tax_amount: number | string | null;
  tax_rate: number | string | null;
}

async function loadTaxConfig(
  tenantId: string,
  order: UnreachableOrderRow,
): Promise<{ taxEnabled: boolean; gstRate: number; taxMode: 'exclusive' | 'inclusive' }> {
  const storedTaxAmount = Number(order.tax_amount ?? 0);
  const storedTaxRate = Number(order.tax_rate ?? 0);
  if (storedTaxAmount > 0) {
    return {
      taxEnabled: true,
      gstRate: storedTaxRate > 0 ? storedTaxRate : 5,
      taxMode: 'exclusive',
    };
  }

  try {
    const { data } = await tenantDb(tenantId)
      .select('restaurant_profile', 'tax_enabled, gst_rate')
      .maybeSingle();
    const row = data as { tax_enabled?: boolean | null; gst_rate?: number | null } | null;
    return {
      taxEnabled: Boolean(row?.tax_enabled),
      gstRate: Number(row?.gst_rate ?? 0),
      taxMode: 'inclusive',
    };
  } catch (err) {
    logger.warn('[unreachable] tax config read failed; using inclusive defaults:', err);
    return { taxEnabled: false, gstRate: 0, taxMode: 'inclusive' };
  }
}

async function loadSurvivorStatus(
  tenantId: string,
  order: Pick<UnreachableOrderRow, 'batch_id' | 'batch_index'>,
): Promise<string | null> {
  if (!order.batch_id || order.batch_index !== 1) return 'delivered';
  try {
    const { data } = await tenantDb(tenantId)
      .select('orders', 'order_status')
      .eq('batch_id', order.batch_id)
      .eq('batch_index', 2)
      .maybeSingle();
    return (data as { order_status?: string | null } | null)?.order_status ?? null;
  } catch (err) {
    logger.warn('[unreachable] survivor read failed; deferring return clock:', err);
    return null;
  }
}

/**
 * S3: shared customer-unreachable cancellation service.
 *
 * The order, money, rider pay, return obligation, report resolution, and COD
 * prepaid-only flag are applied atomically by `resolve_customer_unreachable`.
 * The RPC re-asserts the tenant, order status, and (for rider callers) order
 * ownership + active membership, so a race resolves exactly once.
 */
export async function resolveCustomerUnreachable(
  input: ResolveUnreachableInput,
): Promise<ResolveUnreachableResult> {
  const { tenantId, orderId } = input;

  const { data: orderData, error: orderError } = await tenantDb(tenantId)
    .select(
      'orders',
      'id, restaurant_id, order_status, payment_method, payment_status, rider_id, batch_id, batch_index, items, discount_amount, delivery_fee, total_amount, tax_amount, tax_rate',
    )
    .eq('id', orderId)
    .maybeSingle();

  if (orderError) {
    logger.error('[unreachable] order read failed:', orderError);
    return { success: false, error: 'Could not load order' };
  }

  const order = orderData as unknown as UnreachableOrderRow | null;
  if (!order || order.restaurant_id !== tenantId) {
    return { success: false, outcome: 'not_found', error: 'Order not found' };
  }
  if (order.order_status !== 'out_for_delivery') {
    return { success: false, outcome: 'stale', error: 'Order is no longer out for delivery' };
  }

  const reportKind = normalizeReportKind(input.reportKind);
  const policy = await loadCancellationPolicy(tenantId);
  const tax = await loadTaxConfig(tenantId, order);
  const money = computeUnreachableMoney({
    paymentMethod: order.payment_method,
    policy,
    items: order.items,
    discountAmount: order.discount_amount,
    deliveryFee: order.delivery_fee,
    totalAmount: order.total_amount,
    taxEnabled: tax.taxEnabled,
    gstRate: tax.gstRate,
    taxMode: tax.taxMode,
  });

  const survivorStatus = await loadSurvivorStatus(tenantId, order);
  const clockStartedAt = resolveReturnClockStart({
    batchId: order.batch_id,
    batchIndex: order.batch_index,
    survivorStatus,
    now: input.now,
  });

  const { data, error } = await tenantDb(tenantId).rpc('resolve_customer_unreachable', {
    p_order_id: orderId,
    p_rider_id: input.riderId,
    p_actor: input.actor,
    p_resolution: input.resolution,
    p_report_kind: reportKind,
    p_note: input.note ?? null,
    p_refund_amount: money.refundAmount,
    p_cancellation_fee: money.cancellationFee,
    p_clock_started_at: clockStartedAt,
    p_set_prepaid_only: shouldSetPrepaidOnly({
      paymentMethod: order.payment_method,
      reportKind,
    }),
    p_require_report: input.requireReport,
  });

  if (error) {
    logger.error('[unreachable] resolve RPC failed:', error);
    return { success: false, error: 'Could not resolve the customer-unreachable case' };
  }

  const row = (Array.isArray(data) ? data[0] : data) as
    | {
        outcome?: string;
        report_id?: string | null;
        return_id?: string | null;
        refund_amount?: number | string | null;
        rider_earning?: number | string | null;
        payment_method?: string | null;
      }
    | null
    | undefined;

  if (!row?.outcome || row.outcome !== 'cancelled') {
    const outcome = (row?.outcome ?? 'stale') as ResolveUnreachableResult['outcome'];
    return {
      success: false,
      outcome,
      error:
        outcome === 'no_report'
          ? 'No open unreachable report for this order'
          : outcome === 'not_found'
            ? 'Order not found'
            : 'Order is no longer out for delivery',
    };
  }

  return {
    success: true,
    outcome: 'cancelled',
    data: {
      reportId: row.report_id ?? null,
      returnId: row.return_id ?? null,
      refundAmount: Number(row.refund_amount ?? 0),
      riderEarning: Number(row.rider_earning ?? 0),
      paymentMethod: row.payment_method ?? null,
    },
  };
}
