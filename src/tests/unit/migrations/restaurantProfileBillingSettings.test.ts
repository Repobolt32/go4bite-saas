import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const MIGRATIONS_DIR = join(process.cwd(), 'supabase', 'migrations');
const RUNNER = join(process.cwd(), 'scripts', 'apply_migrations.mjs');
const FILE = '20261017000000_restaurant_profile_billing_settings.sql';

describe('restaurant_profile billing settings migration', () => {
  it('exists on disk and adds gst_rate + bill_footer', () => {
    expect(readdirSync(MIGRATIONS_DIR)).toContain(FILE);
    const sql = readFileSync(join(MIGRATIONS_DIR, FILE), 'utf8');
    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS gst_rate NUMERIC NOT NULL DEFAULT 5/);
    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS bill_footer TEXT/);
  });

  it('is registered in the migration runner allowlist', () => {
    expect(readFileSync(RUNNER, 'utf8')).toContain(`supabase/migrations/${FILE}`);
  });
});
