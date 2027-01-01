import type { SupabaseClient } from '@supabase/supabase-js';
import { supabaseAdmin } from '@/lib/supabaseAdmin';
import type { Database } from '@/types/database.types';

type Tables = Database['public']['Tables'];

// Public signatures below stay table-typed. The query builder itself is
// untyped because supabase-js cannot resolve column keys for a generic table
// union (`Tables[T]['Row']`), which fails the production type check.
const db = supabaseAdmin as unknown as SupabaseClient;

export type TenantTable =
  | 'addon_groups'
  | 'addon_items'
  | 'attributes'
  | 'categories'
  | 'customers'
  | 'dish_ratings'
  | 'items'
  | 'menu_items'
  | 'offers'
  | 'order_daily_counters'
  | 'order_items'
  | 'order_pickup_codes'
  | 'order_returns'
  | 'order_unreachable_call_attempts'
  | 'order_unreachable_reports'
  | 'orders'
  | 'payments'
  | 'restaurant_members'
  | 'restaurant_profile'
  | 'restaurant_settings_v2'
  | 'rider_debt_balances'
  | 'rider_join_codes'
  | 'rider_locations'
  | 'rider_memberships'
  | 'rider_offer_rejections'
  | 'rider_settlements'
  | 'taxes'
  | 'variations'
  | 'whatsapp_outbox';

export const TENANT_TABLES: ReadonlySet<TenantTable> = new Set<TenantTable>([
  'addon_groups',
  'addon_items',
  'attributes',
  'categories',
  'customers',
  'dish_ratings',
  'items',
  'menu_items',
  'offers',
  'order_items',
  'order_pickup_codes',
  'order_daily_counters',
  'order_returns',
  'order_unreachable_call_attempts',
  'order_unreachable_reports',
  'orders',
  'payments',
  'restaurant_members',
  'restaurant_profile',
  'restaurant_settings_v2',
  // #210: per-(restaurant_id, rider_id) penalty debt balance (never global riders).
  'rider_debt_balances',
  'rider_join_codes',
  'rider_locations',
  'rider_memberships',
  'rider_offer_rejections',
  'rider_settlements',
  'taxes',
  'variations',
  // #216: customer-unavailable alert rows are tenant-owned.
  'whatsapp_outbox',
]);

export type TenantInsert<T extends TenantTable> = Tables[T]['Insert'];
export type TenantUpdate<T extends TenantTable> = Tables[T]['Update'];

// S1-01: order creation takes the server tenant as p_restaurant_id. S2-01 adds
// the rider membership/join-code RPCs; later S2 tickets add their own.
const TENANT_RPCS: ReadonlySet<string> = new Set<string>([
  // Ticket #203: per-parcel pickup/dispatch, pickup-issue recovery,
  // batch-safe cancellation and legacy invalid-batch normalization.
  'cancel_order_batch_cleanup',
  'cancel_order_batch_cleanup_v2',
  'dispatch_order_pickup',
  'dispatch_order_pickup_v2',
  'normalize_invalid_prepickup_batch',
  'normalize_invalid_prepickup_batch_v2',
  'report_pickup_issue',
  'report_pickup_issue_v2',
  'verify_order_pickup_code',
  'verify_order_pickup_code_v2',
  // Ticket #202: automatic second-order batching acceptance.
  'accept_second_order_batch_v2',
  // #216: customer-unavailable evidence + dispute RPCs.
  'attach_customer_unavailable_evidence',
  // S4-08: the webhook replay ledger is keyed (restaurant_id, event_id).
  'claim_webhook_event',
  'finalize_webhook_event',
  'create_order_with_items',
  'create_rider_join_code',
  'deliver_order',
  'deliver_order_leave_at_door',
  'disconnect_rider_membership',
  'dispatch_pickup_order',
  // #223: average-only dish rating aggregate (threshold applied in SQL).
  'get_dish_rating_stats',
  // S3 recovery: OTP rows carry the issuing tenant and every RPC requires it.
  'consume_recovery_otp',
  'get_pending_recovery_otp',
  'issue_recovery_otp',
  'list_expired_customer_unavailable_evidence',
  'mark_customer_reached',
  'mark_customer_unavailable_evidence_purged',
  'open_unreachable_report',
  'record_customer_arrival',
  'record_customer_call',
  'record_customer_call_attempt',
  'record_pickup_code_failure',
  'record_recovery_otp_failure',
  'record_rider_location',
  'record_unreachable_retry',
  'redeem_rider_join_code',
  'resolve_customer_unreachable',
  'set_customer_unavailable_dispute',
  'settle_rider_week',
  'start_customer_unavailable_wait',
  'verify_delivery_code',
  'verify_pickup_code',
]);

function assertTenantTable(table: string): asserts table is TenantTable {
  if (!TENANT_TABLES.has(table as TenantTable)) {
    throw new Error(`tenantDb: table "${table}" is not tenant-scoped`);
  }
}

export function tenantDb(tenantId: string) {
  if (typeof tenantId !== 'string' || tenantId.trim() === '') {
    throw new Error('tenantDb: tenantId is required');
  }

  return {
    select<T extends TenantTable>(table: T, columns: string = '*') {
      assertTenantTable(table);
      return db.from(table).select(columns).eq('restaurant_id', tenantId);
    },

    async selectById<T extends TenantTable>(table: T, id: string, columns: string = '*') {
      assertTenantTable(table);
      return db
        .from(table)
        .select(columns)
        .eq('restaurant_id', tenantId)
        .eq('id', id)
        .maybeSingle();
    },

    insert<T extends TenantTable>(table: T, rows: TenantInsert<T> | TenantInsert<T>[]) {
      assertTenantTable(table);
      const list = (Array.isArray(rows) ? rows : [rows]).map((row) => {
        const record = row as Record<string, unknown>;
        const owner = record.restaurant_id;
        if (typeof owner === 'string' && owner !== tenantId) {
          throw new Error(`tenantDb: refusing to insert a row owned by ${owner}`);
        }
        return { ...record, restaurant_id: tenantId };
      });
      return db.from(table).insert(list as unknown as TenantInsert<T>[]);
    },

    upsert<T extends TenantTable>(
      table: T,
      rows: TenantInsert<T> | TenantInsert<T>[],
      onConflict: string
    ) {
      assertTenantTable(table);
      const list = (Array.isArray(rows) ? rows : [rows]).map((row) => {
        const record = row as Record<string, unknown>;
        const owner = record.restaurant_id;
        if (typeof owner === 'string' && owner !== tenantId) {
          throw new Error(`tenantDb: refusing to upsert a row owned by ${owner}`);
        }
        return { ...record, restaurant_id: tenantId };
      });
      return db.from(table).upsert(list as unknown as TenantInsert<T>[], { onConflict });
    },

    update<T extends TenantTable>(table: T, patch: TenantUpdate<T>) {
      assertTenantTable(table);
      if (typeof (patch as Record<string, unknown>).restaurant_id === 'string') {
        throw new Error('tenantDb: refusing to move a row between tenants');
      }
      return db.from(table).update(patch).eq('restaurant_id', tenantId);
    },

    delete<T extends TenantTable>(table: T) {
      assertTenantTable(table);
      return db.from(table).delete().eq('restaurant_id', tenantId);
    },

    rpc(name: string, args: Record<string, unknown> = {}) {
      if (!TENANT_RPCS.has(name)) {
        throw new Error(`tenantDb: RPC "${name}" is not tenant-scoped`);
      }
      return db.rpc(name, { ...args, p_restaurant_id: tenantId });
    },
  };
}
