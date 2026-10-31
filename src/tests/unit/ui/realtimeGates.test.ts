import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

const SRC_ROOTS = [
  join(process.cwd(), 'src/components'),
  join(process.cwd(), 'src/app'),
];

// Views never emit via WAL; base orders/riders are service_role only (anon gets 0 rows)
const BLOCKED_TABLES = ['orders_tracking', 'orders_broadcast', 'riders_tracking', 'orders', 'riders'];

describe('BUG-021: Realtime subscriptions target views / RLS-blocked tables (dead channels)', () => {
  it('no .channel() subscription targets a view or anon-blocked table', () => {
    const offenders: string[] = [];
    for (const root of SRC_ROOTS) {
      for (const file of walk(root)) {
        if (!/\.(ts|tsx)$/.test(file) || file.includes('.test.')) continue;
        const content = readFileSync(file, 'utf8');
        if (!content.includes('.channel(')) continue;
        // extract table: '...' occurrences near postgres_changes
        const tableMatches = [...content.matchAll(/table:\s*['"]([^'"]+)['"]/g)];
        for (const m of tableMatches) {
          const table = m[1];
          if (BLOCKED_TABLES.includes(table)) {
            // Check if this file actually has a .channel(...).on(... table: ) pattern ( Realtime subscription )
            // naive: if .channel exists and this table appears in same file, count as offender
            offenders.push(`${relative(process.cwd(), file)} -> table: '${table}'`);
          }
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it('polling remains primary: files that had dead channels still have polling intervals', () => {
    const checks: { file: string; mustContain: string }[] = [
      { file: 'src/components/owner/OwnerDashboardClient.tsx', mustContain: 'setInterval' },
      { file: 'src/app/track/order/[id]/page.tsx', mustContain: 'setInterval' },
      { file: 'src/app/admin/layout.tsx', mustContain: 'setInterval' },
      { file: 'src/components/LiveOrderBanner.tsx', mustContain: 'setInterval' },
    ];
    const missing: string[] = [];
    for (const { file, mustContain } of checks) {
      const full = join(process.cwd(), file);
      try {
        const content = readFileSync(full, 'utf8');
        if (!content.includes(mustContain)) missing.push(file);
      } catch {
        missing.push(`${file} (not found)`);
      }
    }
    expect(missing).toEqual([]);
  });
});
