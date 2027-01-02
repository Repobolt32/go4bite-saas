import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { resolveBellState } from '@/lib/orderBell';
import { logger } from '@/lib/logger';
import { readDbNowMsOrAppClock } from '@/lib/dbClock';
import type { OrderRow } from '@/types/orders';

export interface AutoCompletedOrderRow {
  id: string;
  auto_completed_at: string;
}

export type AdminLayoutSnapshotSection =
  | 'settings'
  | 'confirmedOrders'
  | 'cancelledOrders'
  | 'autoCompleted';

export interface AdminLayoutSnapshotOptions {
  includeSettings?: boolean;
  includeConfirmed?: boolean;
  includeCancelled?: boolean;
  includeAutoCompleted?: boolean;
}

export interface AdminLayoutSnapshotData {
  deliveryEnabled: boolean;
  confirmedOrders: OrderRow[];
  cancelledOrders: OrderRow[];
  autoCompleted: AutoCompletedOrderRow[];
  failed?: Partial<Record<AdminLayoutSnapshotSection, string>>;
}

/**
 * Shared server-side readers for the admin layout snapshot.
 * Callers must enforce verifyAdminSession() and resolve the request tenant
 * before invoking. `tenantId === null` is the apex deployment bridge; a
 * slug-routed request always passes its tenant id.
 */

export async function readConfirmedOrders(
  tenantId: string | null,
): Promise<{ success: boolean; data?: OrderRow[]; error?: string }> {
  try {
    let queryBuilder = supabaseAdmin
      .from('orders')
      .select('*')
      .is('deleted_at', null)
      .eq('order_status', 'confirmed');
    if (tenantId) {
      queryBuilder = queryBuilder.eq('restaurant_id', tenantId);
    }

    const { data, error } = await queryBuilder.order('created_at', { ascending: true });
    if (error) return { success: false, error: error.message };

    // S1-04: only released orders ring, anchored on COALESCE(paid_at, created_at)
    // for online orders and created_at for COD. Expired orders are left to
    // auto-cancel and stop ringing. Uses the database clock for parity with
    // the owner release predicate.
    const now = await readDbNowMsOrAppClock();
    const ringing = ((data ?? []) as OrderRow[]).filter((order) => {
      const row = order as {
        payment_method?: string | null;
        payment_status?: string | null;
        paid_at?: string | null;
        created_at?: string | null;
      };
      return (
        resolveBellState(
          {
            payment_method: row.payment_method ?? null,
            payment_status: row.payment_status ?? null,
            paid_at: row.paid_at ?? null,
            created_at: row.created_at ?? null,
          },
          now
        ).phase === 'released'
      );
    });

    return { success: true, data: ringing };
  } catch (err) {
    logger.error('[readConfirmedOrders] failed:', err);
    return { success: false, error: 'Confirmed orders unavailable' };
  }
}

export async function readTodayCancelledOrders(
  tenantId: string | null,
): Promise<{ success: boolean; data?: OrderRow[]; error?: string }> {
  try {
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);

    let queryBuilder = supabaseAdmin
      .from('orders')
      .select('id, friendly_id, customer_name, customer_phone, order_status, cancelled_by, cancel_reason, customer_help_message, created_at')
      .eq('order_status', 'cancelled')
      .gte('created_at', startOfToday.toISOString());
    if (tenantId) {
      queryBuilder = queryBuilder.eq('restaurant_id', tenantId);
    }

    const { data, error } = await queryBuilder.order('created_at', { ascending: false });
    if (error || !data) {
      return { success: false, error: error?.message ?? 'Failed to load cancelled orders' };
    }
    return { success: true, data: data as OrderRow[] };
  } catch (err) {
    logger.error('[readTodayCancelledOrders] failed:', err);
    return { success: false, error: 'Cancelled orders unavailable' };
  }
}

export async function readAutoCompletedOrders(
  tenantId: string | null,
): Promise<{ success: boolean; data?: AutoCompletedOrderRow[]; error?: string }> {
  try {
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    let queryBuilder = supabaseAdmin
      .from('orders')
      .select('id, auto_completed_at')
      .not('auto_completed_at', 'is', null)
      .gte('auto_completed_at', since);
    if (tenantId) {
      queryBuilder = queryBuilder.eq('restaurant_id', tenantId);
    }

    const { data, error } = await queryBuilder
      .order('auto_completed_at', { ascending: false })
      .limit(10);

    if (error) return { success: false, error: error.message };
    return { success: true, data: (data as AutoCompletedOrderRow[]) ?? [] };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : 'Failed to load auto-completed orders',
    };
  }
}

async function readDeliveryEnabled(): Promise<{
  success: boolean;
  deliveryEnabled?: boolean;
  error?: string;
}> {
  try {
    const { data, error } = await supabaseAdmin
      .from('app_settings')
      .select('delivery_enabled')
      .eq('id', 'global')
      .single();

    if (error) return { success: false, error: error.message };
    return { success: true, deliveryEnabled: data?.delivery_enabled ?? true };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : 'Failed to load app settings',
    };
  }
}

/**
 * Consolidated admin-layout reader: delivery setting, confirmed orders,
 * today's cancelled orders, and auto-completed orders run in parallel.
 */
export async function readAdminLayoutSnapshot(
  tenantId: string | null,
  options: AdminLayoutSnapshotOptions = {},
): Promise<{ success: boolean; data?: AdminLayoutSnapshotData; error?: string }> {
  const includeSettings = options.includeSettings !== false;
  const includeConfirmed = options.includeConfirmed !== false;
  const includeCancelled = options.includeCancelled !== false;
  const includeAutoCompleted = options.includeAutoCompleted !== false;

  type SettingsResult = { success: boolean; deliveryEnabled?: boolean; error?: string };
  type ConfirmedResult = { success: boolean; data?: OrderRow[]; error?: string };
  type CancelledResult = { success: boolean; data?: OrderRow[]; error?: string };
  type AutoCompletedResult = {
    success: boolean;
    data?: AutoCompletedOrderRow[];
    error?: string;
  };

  const settingsRead: Promise<SettingsResult> = includeSettings
    ? readDeliveryEnabled().catch((err) => {
        logger.error('[readAdminLayoutSnapshot] settings failed:', err);
        return { success: false, error: 'Settings unavailable' };
      })
    : Promise.resolve({ success: true, deliveryEnabled: true });

  const confirmedRead: Promise<ConfirmedResult> = includeConfirmed
    ? readConfirmedOrders(tenantId).catch((err) => {
        logger.error('[readAdminLayoutSnapshot] confirmed orders failed:', err);
        return { success: false, error: 'Confirmed orders unavailable' };
      })
    : Promise.resolve({ success: true, data: [] });

  const cancelledRead: Promise<CancelledResult> = includeCancelled
    ? readTodayCancelledOrders(tenantId).catch((err) => {
        logger.error('[readAdminLayoutSnapshot] cancelled orders failed:', err);
        return { success: false, error: 'Cancelled orders unavailable' };
      })
    : Promise.resolve({ success: true, data: [] });

  const autoCompletedRead: Promise<AutoCompletedResult> = includeAutoCompleted
    ? readAutoCompletedOrders(tenantId).catch((err) => {
        logger.error('[readAdminLayoutSnapshot] auto-completed orders failed:', err);
        return { success: false, error: 'Auto-completed orders unavailable' };
      })
    : Promise.resolve({ success: true, data: [] });

  const [settingsResult, confirmedResult, cancelledResult, autoResult] = await Promise.all([
    settingsRead,
    confirmedRead,
    cancelledRead,
    autoCompletedRead,
  ]);

  const failed: Partial<Record<AdminLayoutSnapshotSection, string>> = {};
  if (!settingsResult.success) failed.settings = settingsResult.error ?? 'Settings unavailable';
  if (!confirmedResult.success) {
    failed.confirmedOrders = confirmedResult.error ?? 'Confirmed orders unavailable';
  }
  if (!cancelledResult.success) {
    failed.cancelledOrders = cancelledResult.error ?? 'Cancelled orders unavailable';
  }
  if (!autoResult.success) {
    failed.autoCompleted = autoResult.error ?? 'Auto-completed orders unavailable';
  }

  const data: AdminLayoutSnapshotData = {
    deliveryEnabled: settingsResult.success ? (settingsResult.deliveryEnabled ?? true) : true,
    confirmedOrders: confirmedResult.success ? (confirmedResult.data ?? []) : [],
    cancelledOrders: cancelledResult.success ? (cancelledResult.data ?? []) : [],
    autoCompleted: autoResult.success ? (autoResult.data ?? []) : [],
  };
  if (Object.keys(failed).length > 0) data.failed = failed;

  return { success: true, data };
}
