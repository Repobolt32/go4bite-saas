import { tenantDb } from '@/lib/tenantDb';
import {
  isSettlementPayableCancellation,
  resolveOrderDisplayEarning,
} from '@/lib/riderPayout';
import { getRiderPayoutConfig } from '@/lib/riderPayoutConfig';

export interface RiderHistoryRow {
  id: string;
  friendly_id: string | null;
  customer_name: string | null;
  delivery_address: string | null;
  distance_km: number | null;
  rider_earning: number | null;
  delivered_at: string | null;
  updated_at: string | null;
  order_status: string | null;
  cancellation_stage?: number | null;
  utf_at?: string | null;
  created_at?: string | null;
}

/**
 * Post-auth 24h trip history read shared between `getRider24HHistory`
 * (Server Action) and `GET /api/rider/history` (abortable HTTP route).
 * Always tenant-scoped through `tenantDb(tenantId)`.
 */
export async function readRider24HHistory(
  riderId: string,
  tenantId: string,
): Promise<RiderHistoryRow[]> {
  const cutoffMs = Date.now() - 24 * 60 * 60 * 1000;

  // History must agree with Earnings and settlement: a cancelled trip the
  // rider was paid for is part of their money history, not a delivered-only
  // feed. Under ADR-0003/0005 only stage-3 cancellations and owner
  // Unable-to-Fulfil (stage 2 with utf_at) are payable, and unpaid
  // cancellations stay out. Cancelled rows use updated_at because cancelOrder
  // clears delivered_at.
  const { data, error } = await tenantDb(tenantId)
    .select(
      'orders',
      'id, friendly_id, customer_name, delivery_address, distance_km, rider_earning, delivered_at, updated_at, order_status, cancellation_stage, utf_at, created_at',
    )
    .eq('rider_id', riderId)
    .in('order_status', ['delivered', 'cancelled'])
    .order('updated_at', { ascending: false })
    .limit(50);

  if (error) {
    throw new Error(error.message);
  }

  const rows = ((data ?? []) as unknown as RiderHistoryRow[])
    .filter((row) => {
      if (row.order_status === 'cancelled') {
        if (!isSettlementPayableCancellation(row)) return false;
        if (!(Number(row.rider_earning ?? 0) > 0)) return false;
        return typeof row.updated_at === 'string' && Date.parse(row.updated_at) >= cutoffMs;
      }
      return typeof row.delivered_at === 'string' && Date.parse(row.delivered_at) >= cutoffMs;
    })
    .slice(0, 20);

  if (rows.some((row) => row.rider_earning == null && row.distance_km != null)) {
    const payoutConfig = await getRiderPayoutConfig(tenantId);
    return rows.map((row) =>
      row.rider_earning == null
        ? { ...row, rider_earning: resolveOrderDisplayEarning(row, payoutConfig) }
        : row,
    );
  }

  return rows;
}
