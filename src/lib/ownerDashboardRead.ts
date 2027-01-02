import { createHash } from 'node:crypto';
import { readOwnerOrders } from '@/lib/ownerOrdersRead';
import {
  readCancelledFingerprintState,
  type CancelledFingerprintState,
} from '@/lib/cancelledOrdersRead';
import {
  readBatchRecommendations,
  readLostBatchAlerts,
  readPendingReturnOrderIds,
  readReturnPenaltyCandidates,
  type BatchRecommendationResult,
  type LostBatchAlert,
  type ReturnPenaltyCandidate,
} from '@/lib/ownerAdvisoriesRead';
import type { OwnerOrderRow } from '@/lib/ownerOrderColumns';
import { logger } from '@/lib/logger';

export type OwnerDashboardSnapshotSection =
  | 'orders'
  | 'recommendations'
  | 'lostBatchAlerts'
  | 'pendingReturnIds'
  | 'penaltyCandidates'
  | 'cancelled';

export interface OwnerDashboardSnapshotOptions {
  query?: string;
  updatedSince?: string;
  includeOrders?: boolean;
  includeRecommendations?: boolean;
  includeLostBatchAlerts?: boolean;
  includePendingReturns?: boolean;
  includePenaltyCandidates?: boolean;
  includeCancelled?: boolean;
}

export interface OwnerDashboardSnapshotData {
  orders: OwnerOrderRow[];
  recommendations: BatchRecommendationResult[];
  lostBatchAlerts: LostBatchAlert[];
  pendingReturnIds: string[];
  penaltyCandidates: ReturnPenaltyCandidate[];
  cancelledFingerprint: string;
  failed?: Partial<Record<OwnerDashboardSnapshotSection, string>>;
}

function computeCancelledFingerprint(state: CancelledFingerprintState): string {
  const sorted = [...state.orders].sort((a, b) => String(a.id).localeCompare(String(b.id)));
  const payload = sorted.map((order) => {
    const ret = state.returns[order.id];
    return [
      order.id ?? null,
      order.updated_at ?? null,
      order.payment_status ?? null,
      order.refund_status ?? null,
      order.refunded_amount ?? null,
      order.cancellation_refund_amount ?? null,
      ret?.status ?? null,
      ret?.confirmed_by ?? null,
      ret?.force_closed_at ?? null,
      ret?.penalty_amount ?? null,
      ret?.handed_back_at ?? null,
    ];
  });
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

export interface OwnerDashboardSnapshotResult {
  success: boolean;
  data?: OwnerDashboardSnapshotData;
  error?: string;
}

/**
 * Shared server-side reader for the consolidated owner dashboard snapshot.
 * Callers must enforce verifyAdminSession() and resolve the request tenant
 * before invoking. `tenantId === null` is the apex deployment bridge.
 */
export async function readOwnerDashboardSnapshot(
  tenantId: string | null,
  options: OwnerDashboardSnapshotOptions = {},
): Promise<OwnerDashboardSnapshotResult> {
  try {
    const query = typeof options.query === 'string' ? options.query : undefined;
    const updatedSince = typeof options.updatedSince === 'string' ? options.updatedSince : undefined;
    const includeOrders = options.includeOrders !== false;
    const includeRecommendations = options.includeRecommendations !== false;
    const includeLostBatchAlerts = options.includeLostBatchAlerts !== false;
    const includePendingReturns = options.includePendingReturns !== false;
    const includePenaltyCandidates = options.includePenaltyCandidates !== false;
    const includeCancelled = options.includeCancelled !== false;

    type OrdersReadResult = { success: boolean; data?: OwnerOrderRow[]; error?: string };
    type RecsReadResult = {
      success: boolean;
      data?: BatchRecommendationResult[];
      error?: string;
    };
    type AlertsReadResult = { success: boolean; data?: LostBatchAlert[]; error?: string };
    type ReturnsReadResult = { success: boolean; data?: string[]; error?: string };
    type PenaltyReadResult = {
      success: boolean;
      data?: ReturnPenaltyCandidate[];
      error?: string;
    };

    const ordersRead: Promise<OrdersReadResult> = includeOrders
      ? readOwnerOrders(tenantId, { query, updatedSince }).catch((err) => {
          logger.error('[readOwnerDashboardSnapshot] orders read failed:', err);
          return { success: false, error: 'Orders unavailable' };
        })
      : Promise.resolve({ success: true, data: [] });

    const recommendationsRead: Promise<RecsReadResult> = includeRecommendations
      ? readBatchRecommendations(tenantId).catch((err) => {
          logger.error('[readOwnerDashboardSnapshot] recommendations read failed:', err);
          return { success: false, error: 'Recommendations unavailable' };
        })
      : Promise.resolve({ success: true, data: [] });

    const alertsRead: Promise<AlertsReadResult> = includeLostBatchAlerts
      ? readLostBatchAlerts(tenantId).catch((err) => {
          logger.error('[readOwnerDashboardSnapshot] lost-batch alerts read failed:', err);
          return { success: false, error: 'Alerts unavailable' };
        })
      : Promise.resolve({ success: true, data: [] });

    const pendingRead: Promise<ReturnsReadResult> = includePendingReturns
      ? readPendingReturnOrderIds(tenantId).catch((err) => {
          logger.error('[readOwnerDashboardSnapshot] pending returns read failed:', err);
          return { success: false, error: 'Returns unavailable' };
        })
      : Promise.resolve({ success: true, data: [] });

    const penaltyRead: Promise<PenaltyReadResult> = includePenaltyCandidates
      ? readReturnPenaltyCandidates(tenantId).catch((err) => {
          logger.error('[readOwnerDashboardSnapshot] penalty candidates read failed:', err);
          return { success: false, error: 'Penalty candidates unavailable' };
        })
      : Promise.resolve({ success: true, data: [] });

    const cancelledRead: Promise<
      | { success: true; data: CancelledFingerprintState }
      | { success: false; error: string }
    > = includeCancelled
      ? readCancelledFingerprintState(tenantId).catch((err) => {
          logger.error('[readOwnerDashboardSnapshot] cancelled fingerprint read failed:', err);
          return { success: false as const, error: 'Cancelled unavailable' };
        })
      : Promise.resolve({
          success: true as const,
          data: { orders: [], returns: {} } satisfies CancelledFingerprintState,
        });

    const [
      ordersResult,
      recommendationsResult,
      alertsResult,
      pendingResult,
      penaltyResult,
      cancelledResult,
    ] = await Promise.all([
      ordersRead,
      recommendationsRead,
      alertsRead,
      pendingRead,
      penaltyRead,
      cancelledRead,
    ]);

    const failed: Partial<Record<OwnerDashboardSnapshotSection, string>> = {};
    if (!ordersResult.success) failed.orders = ordersResult.error ?? 'Orders unavailable';
    if (!recommendationsResult.success) {
      failed.recommendations = recommendationsResult.error ?? 'Recommendations unavailable';
    }
    if (!alertsResult.success) {
      failed.lostBatchAlerts = alertsResult.error ?? 'Alerts unavailable';
    }
    if (!pendingResult.success) {
      failed.pendingReturnIds = pendingResult.error ?? 'Returns unavailable';
    }
    if (!penaltyResult.success) {
      failed.penaltyCandidates = penaltyResult.error ?? 'Penalty candidates unavailable';
    }
    if (!cancelledResult.success) {
      failed.cancelled = cancelledResult.error ?? 'Cancelled unavailable';
    }

    const cancelledFingerprint =
      cancelledResult.success && cancelledResult.data
        ? computeCancelledFingerprint(cancelledResult.data)
        : '';

    const data: OwnerDashboardSnapshotData = {
      orders: ordersResult.success ? (ordersResult.data ?? []) : [],
      recommendations: recommendationsResult.success ? (recommendationsResult.data ?? []) : [],
      lostBatchAlerts: alertsResult.success ? (alertsResult.data ?? []) : [],
      pendingReturnIds: pendingResult.success ? (pendingResult.data ?? []) : [],
      penaltyCandidates: penaltyResult.success ? (penaltyResult.data ?? []) : [],
      cancelledFingerprint,
    };
    if (Object.keys(failed).length > 0) data.failed = failed;

    return { success: true, data };
  } catch (err) {
    logger.error('[readOwnerDashboardSnapshot] failed:', err);
    return { success: false, error: 'Failed to load dashboard snapshot' };
  }
}
