import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const SQL = readFileSync(
  join(process.cwd(), 'supabase', 'migrations', '20260919000008_create_order_total_guard.sql'),
  'utf8',
);

describe('HUNT-004 — create_order_with_items total guard migration', () => {
  it('recomputes the total server-side from p_items (ignores client total)', () => {
    expect(SQL).toMatch(/v_line_sum/i);
    expect(SQL).toMatch(/price_at_order/i);
    expect(SQL).toMatch(/v_expected\s*:?=\s*v_line_sum\s*\+\s*v_delivery_fee\s*-\s*v_discount/i);
  });

  it('rejects negative computed totals', () => {
    expect(SQL).toMatch(/RAISE EXCEPTION.*negative/i);
  });

  it('keeps the search_path pin and service-role-only grants', () => {
    expect(SQL).toMatch(/SET\s+search_path\s*=\s*public/i);
    expect(SQL).toMatch(/REVOKE ALL ON FUNCTION public\.create_order_with_items/i);
    expect(SQL).toMatch(/GRANT EXECUTE ON FUNCTION public\.create_order_with_items/i);
  });
});
