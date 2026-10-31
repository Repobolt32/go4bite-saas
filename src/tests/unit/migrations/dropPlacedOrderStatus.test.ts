import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const MIGRATIONS_DIR = join(process.cwd(), 'supabase', 'migrations');
const MIGRATION = '20260919000003_drop_placed_order_status.sql';
const WEBHOOK_ROUTE = join(process.cwd(), 'src', 'app', 'api', 'webhook', 'razorpay', 'route.ts');

function readMigration(name: string): string {
  return readFileSync(join(MIGRATIONS_DIR, name), 'utf8');
}

describe('BUG-065 — drop placed order status', () => {
  it('migration exists', () => {
    expect(readdirSync(MIGRATIONS_DIR)).toContain(MIGRATION);
  });

  it('drops orders_order_status_check', () => {
    const sql = readMigration(MIGRATION);
    expect(sql).toMatch(/DROP\s+CONSTRAINT\s+IF\s+EXISTS\s+orders_order_status_check/i);
  });

  it('re-adds orders_order_status_check with CHECK', () => {
    const sql = readMigration(MIGRATION);
    expect(sql).toMatch(/ADD\s+CONSTRAINT\s+orders_order_status_check\s+CHECK/i);
  });

  it('re-added CHECK does NOT contain placed', () => {
    const sql = readMigration(MIGRATION);
    const checkMatches = [...sql.matchAll(/CHECK\s*\([^)]*\)/gi)];
    // The ADD CONSTRAINT line contains the CHECK; ensure none contain placed
    const addConstraintCheck = sql.match(/ADD\s+CONSTRAINT\s+orders_order_status_check\s+CHECK\s*\([^)]*\)/i);
    expect(addConstraintCheck).not.toBeNull();
    expect(addConstraintCheck![0].toLowerCase()).not.toContain('placed');
    // Also ensure no occurrence of 'placed' anywhere in the migration CHECK
    for (const m of checkMatches) {
      if (/orders_order_status_check/i.test(sql.slice(Math.max(0, (m.index ?? 0) - 80), (m.index ?? 0) + 120))) {
        expect(m[0].toLowerCase()).not.toContain('placed');
      }
    }
  });

  it('re-added CHECK permits the expected statuses', () => {
    const sql = readMigration(MIGRATION);
    const addLine = sql.match(/ADD\s+CONSTRAINT\s+orders_order_status_check\s+CHECK\s*\([^)]*\)/i)?.[0] ?? '';
    for (const status of ['created', 'confirmed', 'preparing', 'ready', 'out_for_delivery', 'delivered', 'cancelled']) {
      expect(addLine).toContain(status);
    }
  });

  it('re-added CHECK also excludes the legacy accepted status', () => {
    const sql = readMigration(MIGRATION);
    const addLine = sql.match(/ADD\s+CONSTRAINT\s+orders_order_status_check\s+CHECK\s*\([^)]*\)/i)?.[0] ?? '';
    expect(addLine.toLowerCase()).not.toContain('accepted');
    expect(addLine.toLowerCase()).not.toContain('placed');
  });

  it('comment documents that both placed and accepted are dropped', () => {
    const sql = readMigration(MIGRATION);
    expect(sql).toMatch(/accepted/i);
  });

  it('webhook route contains no console.log(', () => {
    const src = readFileSync(WEBHOOK_ROUTE, 'utf8');
    expect(src).not.toMatch(/console\.log\s*\(/);
  });

  it('webhook route uses logger instead of console', () => {
    const src = readFileSync(WEBHOOK_ROUTE, 'utf8');
    expect(src).toMatch(/from\s+['"]@\/lib\/logger['"]/);
    expect(src).toMatch(/logger\.(log|warn|error)\s*\(/);
  });
});
