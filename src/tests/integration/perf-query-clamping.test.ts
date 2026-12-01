import { describe, it, expect, vi } from 'vitest';
import { getCancelledOrdersPageData } from '@/app/admin/cancelled-orders/page';
import { loadHomeMenuForTenant, MENU_ITEM_PERF_COLUMNS } from '@/lib/homeMenu';
import { resolveBridgeTenant } from '@/lib/tenant';
import { supabase } from '@/lib/supabase';
import { supabaseAdmin } from '@/lib/supabaseAdmin';

vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
  unstable_cache: (fn: unknown) => fn,
}));

const ALLOWED_MENU_COLUMNS = new Set([
  'id',
  'name',
  'price',
  'category_id',
  'image_url',
  'description',
  'tags',
  'is_available',
  'is_veg',
]);

describe('perf-query-clamping integration (T1.3, T4.4)', () => {
  it('T1.3: calls real cancelled-orders loader and caps results to 100 rows newest-first', async () => {
    const { orders } = await getCancelledOrdersPageData();

    expect(Array.isArray(orders)).toBe(true);
    expect(orders.length).toBeLessThanOrEqual(100);

    // Verify newest-first ordering
    for (let i = 0; i < orders.length - 1; i++) {
      const t1 = new Date(orders[i].created_at).getTime();
      const t2 = new Date(orders[i + 1].created_at).getTime();
      expect(t1).toBeGreaterThanOrEqual(t2);
    }
  });

  it('T4.4: MENU_ITEM_PERF_COLUMNS restricts menu_items select to needed columns only', async () => {
    const requestedColumns = MENU_ITEM_PERF_COLUMNS.split(',').map((c) => c.trim());
    expect(requestedColumns).not.toContain('*');

    for (const col of requestedColumns) {
      expect(ALLOWED_MENU_COLUMNS.has(col)).toBe(true);
    }

    const res = await supabase.from('menu_items').select(MENU_ITEM_PERF_COLUMNS).limit(10);
    expect(res.error).toBeNull();
    expect(res.data).toBeDefined();

    if (res.data && res.data.length > 0) {
      for (const row of res.data) {
        const rowKeys = Object.keys(row);
        for (const key of rowKeys) {
          expect(ALLOWED_MENU_COLUMNS.has(key)).toBe(true);
        }
      }
    }
  });

  it('T4.4: calls real loadHomeMenuForTenant loader and returns valid menu data', async () => {
    let tenantId = (await resolveBridgeTenant())?.id ?? null;
    if (!tenantId) {
      const { data: firstTenant } = await supabaseAdmin
        .from('restaurants')
        .select('id')
        .eq('status', 'active')
        .limit(1)
        .maybeSingle();
      tenantId = firstTenant?.id ?? null;
    }
    expect(tenantId).toBeTruthy();

    const data = await loadHomeMenuForTenant(tenantId!);
    // In test environment, data can be non-null if menu items exist
    if (data) {
      expect(Array.isArray(data.categories)).toBe(true);
      expect(Array.isArray(data.items)).toBe(true);
    }
  });
});
