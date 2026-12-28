/**
 * Tenant-scoped snapshot/restore for settings tables mutated by integration
 * tests. Unlike a single-tenant global baseline, this keys on `restaurant_id`
 * so parallel/consecutive fixtures on different tenants never clobber each other.
 *
 * Usage:
 * ```ts
 * const restore = await snapshotTenantSettings(tenantId);
 * try {
 *   // mutate settings, offers, profile...
 * } finally {
 *   await restore();
 * }
 * ```
 */
import { supabaseAdmin } from '@/lib/supabaseAdmin';

const TENANT_SETTINGS_TABLES = ['restaurant_settings_v2', 'restaurant_profile', 'offers'] as const;

type TableName = (typeof TENANT_SETTINGS_TABLES)[number];

type Row = Record<string, unknown>;

async function fetchRows(table: TableName, tenantId: string): Promise<Row[]> {
  const { data, error } = await supabaseAdmin
    .from(table)
    .select('*')
    .eq('restaurant_id', tenantId);
  if (error) {
    throw new Error(`[baseline] failed to snapshot ${table} for tenant ${tenantId}: ${error.message}`);
  }
  return (data ?? []) as Row[];
}

/**
 * Captures the tenant's rows in settings tables and returns a restore function.
 * Restore deletes current rows for that tenant and re-inserts the snapshot.
 */
export async function snapshotTenantSettings(tenantId: string): Promise<() => Promise<void>> {
  if (!tenantId) throw new Error('[baseline] tenantId is required');
  const snapshot = new Map<TableName, Row[]>();
  for (const table of TENANT_SETTINGS_TABLES) {
    snapshot.set(table, await fetchRows(table, tenantId));
  }

  return async () => {
    for (const table of TENANT_SETTINGS_TABLES) {
      const { error: delError } = await supabaseAdmin
        .from(table)
        .delete()
        .eq('restaurant_id', tenantId);
      if (delError) {
        throw new Error(`[baseline] failed to clear ${table} for tenant ${tenantId}: ${delError.message}`);
      }
      const rows = snapshot.get(table) ?? [];
      if (rows.length > 0) {
        const { error: insError } = await supabaseAdmin.from(table).insert(rows);
        if (insError) {
          throw new Error(`[baseline] failed to restore ${table} for tenant ${tenantId}: ${insError.message}`);
        }
      }
    }
  };
}
