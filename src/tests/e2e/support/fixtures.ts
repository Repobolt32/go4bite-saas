/**
 * Playwright fixtures for E2E specs.
 *
 * Use `test` from here instead of `@playwright/test`: the extended `test`
 * gives every spec a `resources` fixture that tracks created rows
 * (`orderIds`, `customerPhones`, `riderIds`) and tears them down in
 * dependency order even when the test fails mid-journey.
 *
 * ```ts
 * import { test, expect, newAdminContext, newRiderContext } from './support/fixtures';
 *
 * test('owner cancels order', async ({ page, resources }) => {
 *   // ... create order, then:
 *   resources.orderIds.push(orderId);
 *   resources.customerPhones.push(phone);
 * });
 * ```
 *
 * Settings-mutating specs should also snapshot/restore:
 * ```ts
 * const restore = await snapshotTenantSettings(tenantId);
 * try { ... } finally { await restore(); }
 * ```
 */
import { test as base } from '@playwright/test';
import type { Browser, BrowserContext } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { adminSessionCookie, mintAdminToken, mintRiderToken } from '../authTokens';
import { createE2EClient } from '../e2eMenuSeed';

export interface E2EResources {
  orderIds: string[];
  customerPhones: string[];
  riderIds: string[];
}

export interface E2EFixtures {
  /** Track rows created by the test; torn down in reverse dependency order. */
  resources: E2EResources;
}

let cachedClient: SupabaseClient | null = null;
function e2eClient(): SupabaseClient {
  if (!cachedClient) cachedClient = createE2EClient();
  return cachedClient;
}

async function deleteOrders(ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  const supabase = e2eClient();
  await supabase.from('order_items').delete().in('order_id', ids);
  await supabase.from('orders').delete().in('id', ids);
}

async function deleteOrdersByPhones(phones: string[]): Promise<void> {
  if (phones.length === 0) return;
  const supabase = e2eClient();
  const { data } = await supabase.from('orders').select('id').in('customer_phone', phones);
  const ids = ((data ?? []) as Array<{ id: string }>).map((r) => r.id);
  await deleteOrders(ids);
}

async function deleteCustomersByPhones(phones: string[]): Promise<void> {
  if (phones.length === 0) return;
  await e2eClient().from('customers').delete().in('phone', phones);
}

async function deleteRider(riderId: string): Promise<void> {
  const supabase = e2eClient();
  const { count } = await supabase
    .from('orders')
    .select('id', { count: 'exact', head: true })
    .eq('rider_id', riderId);
  if ((count ?? 0) > 0) {
    console.warn(`[e2e cleanup] rider ${riderId} still referenced by ${count} order(s)`);
    return;
  }
  await supabase.from('batches').delete().eq('rider_id', riderId);
  await supabase.from('rider_settlements').delete().eq('rider_id', riderId);
  await supabase.from('rider_locations').delete().eq('rider_id', riderId);
  await supabase.from('rider_offer_rejections').delete().eq('rider_id', riderId);
  await supabase.from('rider_memberships').delete().eq('rider_id', riderId);
  await supabase.from('riders').delete().eq('id', riderId);
}

/**
 * Cleanup runs even when the test fails: orders first (items then order),
 * then customers by phone, then riders after their dependent rows.
 */
export const test = base.extend<E2EFixtures>({
  // Playwright requires the fixture argument to be a destructuring pattern.
  resources: async ({}, runTest) => {
    const resources: E2EResources = { orderIds: [], customerPhones: [], riderIds: [] };
    await runTest(resources);

    try {
      await deleteOrders(resources.orderIds);
    } catch (err) {
      console.warn('[e2e cleanup] failed to delete tracked orders:', err);
    }
    try {
      await deleteOrdersByPhones(resources.customerPhones);
    } catch (err) {
      console.warn('[e2e cleanup] failed to delete orders by phone:', err);
    }
    try {
      await deleteCustomersByPhones(resources.customerPhones);
    } catch (err) {
      console.warn('[e2e cleanup] failed to delete customers:', err);
    }
    for (const riderId of resources.riderIds) {
      try {
        await deleteRider(riderId);
      } catch (err) {
        console.warn(`[e2e cleanup] failed to delete rider ${riderId}:`, err);
      }
    }
  },
});

export { expect } from '@playwright/test';

const TENANT_SETTINGS_TABLES = ['restaurant_settings_v2', 'restaurant_profile', 'offers'] as const;

/**
 * Snapshots a tenant's settings rows and returns a restore function. Call in
 * `finally` (or before mutating settings through the admin UI) so a failed
 * spec leaves the shared throwaway tenant baseline intact.
 */
export async function snapshotTenantSettings(tenantId: string): Promise<() => Promise<void>> {
  if (!tenantId) throw new Error('[e2e baseline] tenantId is required');
  const supabase = e2eClient();
  const snapshot = new Map<string, Record<string, unknown>[]>();
  for (const table of TENANT_SETTINGS_TABLES) {
    const { data, error } = await supabase.from(table).select('*').eq('restaurant_id', tenantId);
    if (error) throw new Error(`[e2e baseline] snapshot ${table} failed: ${error.message}`);
    snapshot.set(table, (data ?? []) as Record<string, unknown>[]);
  }
  return async () => {
    for (const table of TENANT_SETTINGS_TABLES) {
      const del = await supabase.from(table).delete().eq('restaurant_id', tenantId);
      if (del.error) throw new Error(`[e2e baseline] clear ${table} failed: ${del.error.message}`);
      const rows = snapshot.get(table) ?? [];
      if (rows.length > 0) {
        const ins = await supabase.from(table).insert(rows);
        if (ins.error) throw new Error(`[e2e baseline] restore ${table} failed: ${ins.error.message}`);
      }
    }
  };
}

const DEFAULT_BASE_URL = process.env.E2E_BASE_URL || 'http://localhost:3000';

/** Browser context with a freshly minted admin session cookie. */
export async function newAdminContext(
  browser: Browser,
  baseURL: string = DEFAULT_BASE_URL,
): Promise<BrowserContext> {
  const context = await browser.newContext({ baseURL });
  await context.addCookies([adminSessionCookie(await mintAdminToken(), baseURL)]);
  return context;
}

/** Browser context with a freshly minted rider session cookie. */
export async function newRiderContext(
  browser: Browser,
  rider: { id: string; name: string; phone: string },
  options: { baseURL?: string } = {},
): Promise<BrowserContext> {
  const baseURL = options.baseURL ?? DEFAULT_BASE_URL;
  const context = await browser.newContext({ baseURL });
  await context.addCookies([
    {
      name: 'rider_session',
      value: await mintRiderToken(rider),
      url: baseURL,
      httpOnly: true,
    },
  ]);
  return context;
}
