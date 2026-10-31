import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const MIGRATIONS_DIR = join(process.cwd(), 'supabase', 'migrations');
const MIGRATION = '20260919000001_orders_tracking_security_invoker.sql';

function readMigration(name: string): string {
  return readFileSync(join(MIGRATIONS_DIR, name), 'utf8');
}

describe('BUG-039 — orders_tracking security_invoker lockdown', () => {
  it('migration file exists', () => {
    expect(readdirSync(MIGRATIONS_DIR)).toContain(MIGRATION);
  });

  it('sets security_invoker = true on public.orders_tracking', () => {
    const sql = readMigration(MIGRATION);
    expect(sql).toMatch(/ALTER\s+VIEW\s+public\.orders_tracking\s+SET\s*\(\s*security_invoker\s*=\s*true\s*\)/i);
  });

  it('revokes SELECT on public.orders_tracking from anon', () => {
    const sql = readMigration(MIGRATION);
    expect(sql).toMatch(/REVOKE\s+SELECT\s+ON\s+public\.orders_tracking\s+FROM\s+anon/i);
  });
});
