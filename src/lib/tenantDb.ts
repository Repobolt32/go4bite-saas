import type { SupabaseClient } from '@supabase/supabase-js';
import type {
  PostgrestClientOptions,
  PostgrestError,
  PostgrestFilterBuilder,
  PostgrestSingleResponse,
} from '@supabase/postgrest-js';
import { supabaseAdmin } from '@/lib/supabaseAdmin';
import type { Database } from '@/types/database.types';

type Tables = Database['public']['Tables'];

// Public signatures below stay table-typed. The query builder itself is
// untyped because supabase-js cannot resolve column keys for a generic table
// union (`Tables[T]['Row']`), which fails the production type check.
const db = supabaseAdmin as unknown as SupabaseClient;

// A tenant-bound query builder: every chain method keeps the table row type,
// so call sites never fall back to supabase's GenericStringError.
type TenantFilter<T extends TenantTable> = PostgrestFilterBuilder<
  PostgrestClientOptions,
  Database['public'],
  Tables[T]['Row'],
  Tables[T]['Row'][],
  T,
  [],
  'GET'
>;

type TenantRpcResult<T> = { data: T | null; error: PostgrestError | null };

export type TenantTable =
  | 'addon_groups'
  | 'addon_items'
  | 'attributes'
  | 'batches'
  | 'categories'
  | 'customers'
  | 'delivery_assignments'
  | 'dish_ratings'
  | 'items'
  | 'menu_items'
  | 'offers'
  | 'order_items'
  | 'order_pickup_otps'
  | 'order_return_otps'
  | 'order_returns'
  | 'orders'
  | 'payments'
  | 'restaurant_settings_v2'
  | 'rider_join_codes'
  | 'rider_locations'
  | 'rider_memberships'
  | 'rider_offer_rejections'
  | 'rider_settlements'
  | 'taxes'
  | 'variations';

export const TENANT_TABLES: ReadonlySet<TenantTable> = new Set<TenantTable>([
  'addon_groups',
  'addon_items',
  'attributes',
  'batches',
  'categories',
  'customers',
  'delivery_assignments',
  'dish_ratings',
  'items',
  'menu_items',
  'offers',
  'order_items',
  'order_pickup_otps',
  'order_return_otps',
  'order_returns',
  'orders',
  'payments',
  'restaurant_settings_v2',
  'rider_join_codes',
  'rider_locations',
  'rider_memberships',
  'rider_offer_rejections',
  'rider_settlements',
  'taxes',
  'variations',
]);

export type TenantInsert<T extends TenantTable> = Tables[T]['Insert'];
export type TenantUpdate<T extends TenantTable> = Tables[T]['Update'];

// Tenant RPCs must be called through tenantDb so p_restaurant_id is injected.
const TENANT_RPCS: ReadonlySet<string> = new Set<string>([
  'create_order_with_items',
  'deliver_order',
  'disconnect_rider_membership',
  'join_batch',
  'join_batch_held_pair',
  'record_rider_location',
  'redeem_rider_join_code',
  'settle_rider_week',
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
    select<T extends TenantTable>(table: T, columns: string = '*'): TenantFilter<T> {
      assertTenantTable(table);
      return db
        .from(table)
        .select(columns)
        .eq('restaurant_id', tenantId) as unknown as TenantFilter<T>;
    },

    async selectById<T extends TenantTable>(
      table: T,
      id: string,
      columns: string = '*'
    ): Promise<PostgrestSingleResponse<Tables[T]['Row'] | null>> {
      assertTenantTable(table);
      return (await db
        .from(table)
        .select(columns)
        .eq('restaurant_id', tenantId)
        .eq('id', id)
        .maybeSingle()) as unknown as PostgrestSingleResponse<Tables[T]['Row'] | null>;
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
      return db
        .from(table)
        .insert(list as unknown as TenantInsert<T>[]) as unknown as TenantFilter<T>;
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
      return db
        .from(table)
        .upsert(list as unknown as TenantInsert<T>[], { onConflict }) as unknown as TenantFilter<T>;
    },

    update<T extends TenantTable>(table: T, patch: TenantUpdate<T>) {
      assertTenantTable(table);
      if (typeof (patch as Record<string, unknown>).restaurant_id === 'string') {
        throw new Error('tenantDb: refusing to move a row between tenants');
      }
      return db
        .from(table)
        .update(patch)
        .eq('restaurant_id', tenantId) as unknown as TenantFilter<T>;
    },

    delete<T extends TenantTable>(table: T): TenantFilter<T> {
      assertTenantTable(table);
      return db
        .from(table)
        .delete()
        .eq('restaurant_id', tenantId) as unknown as TenantFilter<T>;
    },

    async rpc<T = string>(
      name: string,
      args: Record<string, unknown> = {}
    ): Promise<TenantRpcResult<T>> {
      if (!TENANT_RPCS.has(name)) {
        throw new Error(`tenantDb: RPC "${name}" is not tenant-scoped`);
      }
      const { data, error } = await db.rpc(name, { ...args, p_restaurant_id: tenantId });
      return { data: (data ?? null) as T | null, error };
    },
  };
}
