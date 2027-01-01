'use server';

import { revalidatePath } from 'next/cache';
import { verifyAdminSession } from '@/lib/auth';
import { isValidUUID } from '@/lib/validation';
import { logger } from '@/lib/logger';
import { tenantDb } from '@/lib/tenantDb';
import { mintCustomerUnavailableEvidenceSignedUrl } from '@/lib/customerUnavailableEvidence';
import {
  CUSTOMER_UNAVAILABLE_ALERT_EVENT,
  alertStateFor,
  buildCustomerUnavailableTimeline,
  customerUnavailableRefusalMessage,
  isEvidencePathInCase,
  type CustomerUnavailableAttemptInfo,
  type CustomerUnavailableCaseReview,
  type CustomerUnavailableDisputeState,
  type CustomerUnavailableEvidenceInfo,
  type CustomerUnavailableFinancialOutcome,
} from '@/lib/customerUnavailable';

interface ActionResult<T = unknown> {
  success: boolean;
  data?: T;
  error?: string;
  reason?: string;
}

function firstRow<T>(data: unknown): T | null {
  if (Array.isArray(data)) return (data[0] as T | undefined) ?? null;
  return (data as T | null | undefined) ?? null;
}

async function authorizeOwner(): Promise<{ ok: true; tenantId: string } | { ok: false; error: string }> {
  const auth = await verifyAdminSession();
  if (!auth.success || !auth.session?.tenantId) {
    return { ok: false, error: auth.error ?? 'Unauthorized' };
  }
  return { ok: true, tenantId: auth.session.tenantId };
}

interface OrderReviewRow {
  id: string;
  payment_method?: string | null;
  payment_status?: string | null;
  refund_status?: string | null;
  refunded_amount?: number | string | null;
  total_amount?: number | string | null;
  delivery_fee?: number | string | null;
  cancellation_refund_amount?: number | string | null;
  cancellation_stage?: number | string | null;
  rider_earning?: number | string | null;
  rider_base_pay?: number | string | null;
  rider_return_pay?: number | string | null;
  rider_peak_pay?: number | string | null;
  customer_arrival_at?: string | null;
}

interface CaseReviewRow {
  id: string;
  order_id: string;
  status: string;
  outcome: string | null;
  wait_started_at: string;
  wait_expires_at: string;
  declared_at: string | null;
  resolved_at: string | null;
  evidence_object_path: string | null;
  evidence_content_type: string | null;
  evidence_size_bytes: number | string | null;
  evidence_uploaded_at: string | null;
  evidence_purged_at: string | null;
  dispute_status: string;
  dispute_opened_at: string | null;
  dispute_closed_at: string | null;
}

interface OutboxAlertRow {
  status?: string | null;
  attempts?: number | string | null;
  sent_at?: string | null;
  provider_message_id?: string | null;
  last_error?: string | null;
}

interface ReturnRow {
  status?: string | null;
  return_leg_earning?: number | string | null;
  created_at?: string | null;
}

/**
 * #216: owner review timeline + short-lived signed evidence link + financial
 * outcome. All reads are tenant-scoped through tenantDb(session tenant).
 */
export async function getCustomerUnavailableCaseReview(
  orderId: string,
): Promise<ActionResult<CustomerUnavailableCaseReview>> {
  const auth = await authorizeOwner();
  if (!auth.ok) return { success: false, error: auth.error };
  if (!isValidUUID(orderId)) return { success: false, error: 'Invalid order ID' };
  const tenantId = auth.tenantId;

  try {
    const { data: orderRaw, error: orderError } = await tenantDb(tenantId)
      .select(
        'orders',
        'id, payment_method, payment_status, refund_status, refunded_amount, total_amount, delivery_fee, cancellation_refund_amount, cancellation_stage, rider_earning, rider_base_pay, rider_return_pay, rider_peak_pay, customer_arrival_at',
      )
      .eq('id', orderId)
      .maybeSingle();
    if (orderError) {
      logger.error('[getCustomerUnavailableCaseReview] order read failed:', orderError);
      return { success: false, error: 'Could not load case review' };
    }
    if (!orderRaw) return { success: false, error: 'Order not found' };
    const order = orderRaw as unknown as OrderReviewRow;

    const { data: caseRaw, error: caseError } = await tenantDb(tenantId)
      .select(
        'order_unreachable_reports',
        'id, order_id, status, outcome, wait_started_at, wait_expires_at, declared_at, resolved_at, evidence_object_path, evidence_content_type, evidence_size_bytes, evidence_uploaded_at, evidence_purged_at, dispute_status, dispute_opened_at, dispute_closed_at',
      )
      .eq('order_id', orderId)
      .not('wait_started_at', 'is', null)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (caseError) {
      logger.error('[getCustomerUnavailableCaseReview] case read failed:', caseError);
      return { success: false, error: 'Could not load case review' };
    }
    if (!caseRaw) return { success: false, error: 'No customer-unavailable case for this order' };
    const c = caseRaw as unknown as CaseReviewRow;

    const [attemptsRes, outboxRes, returnRes] = await Promise.all([
      tenantDb(tenantId)
        .select('order_unreachable_call_attempts', 'sequence, attempted_at')
        .eq('order_id', orderId)
        .order('sequence', { ascending: true }),
      tenantDb(tenantId)
        .select('whatsapp_outbox', 'status, attempts, sent_at, provider_message_id, last_error')
        .eq('order_id', orderId)
        .eq('event_type', CUSTOMER_UNAVAILABLE_ALERT_EVENT)
        .maybeSingle(),
      tenantDb(tenantId)
        .select('order_returns', 'status, return_leg_earning, created_at')
        .eq('order_id', orderId)
        .maybeSingle(),
    ]);

    const attempts: CustomerUnavailableAttemptInfo[] = Array.isArray(attemptsRes.data)
      ? (attemptsRes.data as unknown as Array<{ sequence: number | string; attempted_at: string }>).map(
          (a) => ({ sequence: Number(a.sequence), attempted_at: a.attempted_at }),
        )
      : [];

    const outbox = (outboxRes.data ?? null) as unknown as OutboxAlertRow | null;
    const alertStatus = outbox?.status ?? null;
    const alert = {
      status: alertStatus,
      attempts: Number(outbox?.attempts ?? 0),
      sent_at: outbox?.sent_at ?? null,
      provider_message_id: outbox?.provider_message_id ?? null,
      last_error: outbox?.last_error ?? null,
      state: alertStateFor(alertStatus),
    };

    const purged = Boolean(c.evidence_purged_at);
    const validPath = isEvidencePathInCase(tenantId, orderId, c.id, c.evidence_object_path);
    const hasEvidence = validPath && !purged;
    const signed = hasEvidence
      ? await mintCustomerUnavailableEvidenceSignedUrl(
          tenantId,
          orderId,
          c.id,
          c.evidence_object_path,
        )
      : null;
    const evidence: CustomerUnavailableEvidenceInfo = {
      available: hasEvidence,
      purged,
      purged_at: c.evidence_purged_at,
      uploaded_at: c.evidence_uploaded_at,
      content_type: c.evidence_content_type,
      size: c.evidence_size_bytes != null ? Number(c.evidence_size_bytes) : null,
      signed_url: signed?.url ?? null,
      signed_url_expires_in: signed?.expiresIn ?? null,
    };

    const ret = (returnRes.data ?? null) as unknown as ReturnRow | null;

    const timeline = buildCustomerUnavailableTimeline({
      customerArrivalAt: order.customer_arrival_at ?? null,
      waitStartedAt: c.wait_started_at,
      waitExpiresAt: c.wait_expires_at,
      declaredAt: c.declared_at,
      resolvedAt: c.resolved_at,
      outcome: c.outcome,
      evidenceUploadedAt: c.evidence_uploaded_at,
      evidencePurgedAt: c.evidence_purged_at,
      disputeOpenedAt: c.dispute_opened_at,
      disputeClosedAt: c.dispute_closed_at,
      attempts,
    });

    const financial: CustomerUnavailableFinancialOutcome = {
      totalAmount: Number(order.total_amount ?? 0),
      deliveryFee: Number(order.delivery_fee ?? 0),
      refundAmount: Number(order.cancellation_refund_amount ?? 0),
      paymentMethod: order.payment_method ?? null,
      paymentStatus: order.payment_status ?? null,
      refundStatus: order.refund_status ?? null,
      refundedAmount: order.refunded_amount != null ? Number(order.refunded_amount) : null,
      cancellationStage:
        order.cancellation_stage != null ? Number(order.cancellation_stage) : null,
      riderEarning: order.rider_earning != null ? Number(order.rider_earning) : null,
      riderBasePay: order.rider_base_pay != null ? Number(order.rider_base_pay) : null,
      riderReturnPay: order.rider_return_pay != null ? Number(order.rider_return_pay) : null,
      riderPeakPay: order.rider_peak_pay != null ? Number(order.rider_peak_pay) : null,
      returnStatus: ret?.status ?? null,
      returnLegEarning: ret?.return_leg_earning != null ? Number(ret.return_leg_earning) : null,
      returnCreatedAt: ret?.created_at ?? null,
    };

    const status = c.declared_at
      ? 'declared'
      : c.status === 'open'
        ? 'active'
        : 'resolved';
    const outcome = c.outcome ?? (c.declared_at ? 'customer_unavailable' : null);

    const review: CustomerUnavailableCaseReview = {
      orderId,
      caseId: c.id,
      status,
      outcome,
      waitStartedAt: c.wait_started_at,
      waitExpiresAt: c.wait_expires_at,
      declaredAt: c.declared_at,
      resolvedAt: c.resolved_at,
      disputeStatus: c.dispute_status,
      disputeOpenedAt: c.dispute_opened_at,
      disputeClosedAt: c.dispute_closed_at,
      attempts,
      alert,
      evidence,
      timeline,
      financial,
    };
    return { success: true, data: review };
  } catch (err) {
    logger.error('[getCustomerUnavailableCaseReview] failed:', err);
    return { success: false, error: 'Could not load case review' };
  }
}

/**
 * #216: owner opens a dispute, pausing the 7-day evidence retention clock.
 */
export async function openCustomerUnavailableDispute(
  orderId: string,
): Promise<ActionResult<CustomerUnavailableDisputeState>> {
  return setDispute(orderId, true);
}

/**
 * #216: owner closes a dispute, restarting the 7-day evidence retention clock
 * from the close time.
 */
export async function closeCustomerUnavailableDispute(
  orderId: string,
): Promise<ActionResult<CustomerUnavailableDisputeState>> {
  return setDispute(orderId, false);
}

async function setDispute(
  orderId: string,
  open: boolean,
): Promise<ActionResult<CustomerUnavailableDisputeState>> {
  const auth = await authorizeOwner();
  if (!auth.ok) return { success: false, error: auth.error };
  if (!isValidUUID(orderId)) return { success: false, error: 'Invalid order ID' };
  try {
    const { data, error } = await tenantDb(auth.tenantId).rpc(
      'set_customer_unavailable_dispute',
      { p_order_id: orderId, p_open: open },
    );
    if (error) {
      logger.error('[setCustomerUnavailableDispute] RPC failed:', error);
      return { success: false, error: open ? 'Could not open dispute' : 'Could not close dispute' };
    }
    const row = firstRow<{
      result?: string;
      reason?: string | null;
      dispute_status?: string | null;
      dispute_opened_at?: string | null;
      dispute_closed_at?: string | null;
    }>(data);
    const okResults = open ? ['opened', 'existing'] : ['closed', 'existing'];
    if (!row || !row.result || !okResults.includes(row.result)) {
      const reason = row?.reason ?? null;
      return {
        success: false,
        error: customerUnavailableRefusalMessage(reason),
        reason: reason ?? undefined,
      };
    }
    revalidatePath('/admin/orders');
    revalidatePath('/admin/cancelled-orders');
    return {
      success: true,
      data: {
        disputeStatus: row.dispute_status ?? (open ? 'open' : 'closed'),
        disputeOpenedAt: row.dispute_opened_at ?? null,
        disputeClosedAt: row.dispute_closed_at ?? null,
      },
    };
  } catch (err) {
    logger.error('[setCustomerUnavailableDispute] failed:', err);
    return { success: false, error: open ? 'Could not open dispute' : 'Could not close dispute' };
  }
}
