import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const MIGRATIONS_DIR = join(process.cwd(), 'supabase', 'migrations');
const PIN_MIGRATION = '20260917000000_wave_g_search_path_pins.sql';

function readMigration(name: string): string {
  return readFileSync(join(MIGRATIONS_DIR, name), 'utf8');
}

const UNPINNED_FUNCTIONS = [
  { name: 'auto_reject_expired_orders', signature: '()' },
  { name: 'create_order_with_items', signature: '(jsonb, jsonb)' },
  { name: 'deliver_order', signature: '(uuid, uuid, numeric)' },
  { name: 'increment_rider_settlement', signature: '(uuid, numeric)' },
];

describe('BUG-019 — wave G search_path pins migration', () => {
  it('pin migration exists', () => {
    expect(readdirSync(MIGRATIONS_DIR)).toContain(PIN_MIGRATION);
  });

  it.each(UNPINNED_FUNCTIONS)(
    '$name is pinned via ALTER FUNCTION ... SET search_path',
    ({ name }) => {
      const sql = readMigration(PIN_MIGRATION);
      expect(sql).toMatch(
        new RegExp(
          `ALTER\\s+FUNCTION\\s+public\\.${name}\\s*\\([^)]*\\)\\s+SET\\s+search_path`,
          'i',
        ),
      );
    },
  );

  it('pins all 4 previously-unpinned SECURITY DEFINER functions', () => {
    const sql = readMigration(PIN_MIGRATION);
    const alterCount = (sql.match(/ALTER\s+FUNCTION/gi) || []).length;
    expect(alterCount).toBe(4);
  });
});
