import { readOwnerOrders } from '@/lib/ownerOrdersRead';
import {
  readBatchRecommendations,
  readLostBatchAlerts,
  readPendingReturnOrderIds,
  readReturnPenaltyCandidates,
  type BatchRecommendationResult,
  type LostBatchAlert,
  type ReturnPenaltyCandidate,
} from '@/lib/ownerAdvisoriesRead';
import { computeMonthlyUsage, type MonthlyUsageData } from '@/lib/monthlyUsage';
import type { OrderRow } from '@/types/orders';
import { logger } from '@/lib/logger';

export type OwnerDashboardSnapshotSection =
  | 'orders'
  | 'recommendations'
  | 'lostBatchAlerts'
  | 'pendingReturnIds'
  | 'penaltyCandidates'
  | 'usage';

export interface OwnerDashboardSnapshotOptions {
  query?: string;
  updatedSince?: string;
  includeOrders?: boolean;
  includeRecommendations?: boolean;
  includeLostBatchAlerts?: boolean;
  includePendingReturns?: boolean;
  includePenaltyCandidates?: boolean;
  includeUsage?: boolean;
}

export interface OwnerDashboardSnapshotData {
  orders: OrderRow[];
  recommendations: BatchRecommendationResult[];
  lostBatchAlerts: LostBatchAlert[];
  pendingReturnIds: string[];
  penaltyCandidates: ReturnPenaltyCandidate[];
  usage: MonthlyUsageData | null;
  failed?: Partial<Record<OwnerDashboardSnapshotSection, string>>;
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
    const includeUsage = options.includeUsage !== false;

    type OrdersReadResult = { success: boolean; data?: OrderRow[]; error?: string };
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

    const [
      ordersResult,
      recommendationsResult,
      alertsResult,
      pendingResult,
      penaltyResult,
      usageResult,
    ] = await Promise.all([
      ordersRead,
      recommendationsRead,
      alertsRead,
      pendingRead,
      penaltyRead,
      includeUsage ? computeMonthlyUsage(tenantId) : Promise.resolve(null),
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
    if (includeUsage && (!usageResult || !usageResult.success)) {
      failed.usage = usageResult?.error ?? 'Usage unavailable';
    }

    const data: OwnerDashboardSnapshotData = {
      orders: ordersResult.success ? (ordersResult.data ?? []) : [],
      recommendations: recommendationsResult.success ? (recommendationsResult.data ?? []) : [],
      lostBatchAlerts: alertsResult.success ? (alertsResult.data ?? []) : [],
      pendingReturnIds: pendingResult.success ? (pendingResult.data ?? []) : [],
      penaltyCandidates: penaltyResult.success ? (penaltyResult.data ?? []) : [],
      usage: includeUsage && usageResult?.success ? (usageResult.data ?? null) : null,
    };
    if (Object.keys(failed).length > 0) data.failed = failed;

    return { success: true, data };
  } catch (err) {
    logger.error('[readOwnerDashboardSnapshot] failed:', err);
    return { success: false, error: 'Failed to load dashboard snapshot' };
  }
}
