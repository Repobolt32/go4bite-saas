import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { copyFileSync, mkdtempSync, readdirSync, rmSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import type { Client } from 'pg';
import { startEmbeddedPostgres, type EmbeddedPgHandle } from './support/embeddedPg';

const MIGRATIONS_DIR = join(process.cwd(), 'supabase', 'migrations');
const MIGRATION = '20270101001400_visiting_card_address.sql';

function replayMod() {
  const require = createRequire(import.meta.url);
  return require('../../../../scripts/replay-migrations.js') as {
    replay: (args: { dir: string; client: Client }) => Promise<{ applied: number; total: number }>;
  };
}

async function createRestaurant(client: Client, name: string): Promise<string> {
  const { rows } = await client.query<{ id: string }>(
    'INSERT INTO public.restaurants (name) VALUES ($1) RETURNING id',
    [name],
  );
  return rows[0].id;
}

describe('visiting_card_address migration', () => {
  let pg: EmbeddedPgHandle;
  let tmpDir: string;

  beforeAll(async () => {
    pg = await startEmbeddedPostgres({ prefix: 'visiting-card-', portBase: 58200 });
    tmpDir = mkdtempSync(join(os.tmpdir(), 'visiting-card-migrations-'));
    const dir = join(tmpDir, 'migrations');
    mkdirSync(dir);
    for (const file of readdirSync(MIGRATIONS_DIR)) {
      if (file.endsWith('.sql')) {
        copyFileSync(join(MIGRATIONS_DIR, file), join(dir, file));
      }
    }
    const applied = await replayMod().replay({ dir, client: pg.client });
    expect(applied.applied).toBe(applied.total);
  }, 300000);

  afterAll(async () => {
    await pg?.stop();
    if (tmpDir) rmSync(tmpDir, { recursive: true, force: true });
  });

  it('adds nullable TEXT visiting_card_address to restaurant_profile', async () => {
    const client = pg.client;
    expect(readdirSync(MIGRATIONS_DIR)).toContain(MIGRATION);

    const column = await client.query<{
      data_type: string;
      is_nullable: string;
      column_default: string | null;
    }>(
      `SELECT data_type, is_nullable, column_default
         FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'restaurant_profile'
          AND column_name = 'visiting_card_address'`,
    );
    expect(column.rows).toEqual([
      { data_type: 'text', is_nullable: 'YES', column_default: null },
    ]);
  });

  it('stores multiline card addresses per tenant and defaults existing rows to NULL', async () => {
    const client = pg.client;
    const tenantA = await createRestaurant(client, 'Card Tenant A');
    const tenantB = await createRestaurant(client, 'Card Tenant B');

    await client.query(
      'INSERT INTO public.restaurant_profile (restaurant_id, name) VALUES ($1, $2)',
      [tenantA, 'Card Tenant A'],
    );
    const defaulted = await client.query<{ visiting_card_address: string | null }>(
      'SELECT visiting_card_address FROM public.restaurant_profile WHERE restaurant_id = $1',
      [tenantA],
    );
    expect(defaulted.rows).toEqual([{ visiting_card_address: null }]);

    const multiline = '12 Temple Street\nNear Clock Tower\nBengaluru 560001';
    await client.query(
      'UPDATE public.restaurant_profile SET visiting_card_address = $1 WHERE restaurant_id = $2',
      [multiline, tenantA],
    );
    await client.query(
      'INSERT INTO public.restaurant_profile (restaurant_id, name, visiting_card_address) VALUES ($1, $2, $3)',
      [tenantB, 'Card Tenant B', 'Other tenant address'],
    );

    const rows = await client.query<{ restaurant_id: string; visiting_card_address: string | null }>(
      'SELECT restaurant_id, visiting_card_address FROM public.restaurant_profile ORDER BY restaurant_id',
    );
    const byTenant = new Map(rows.rows.map((r) => [r.restaurant_id, r.visiting_card_address]));
    expect(byTenant.get(tenantA)).toBe(multiline);
    expect(byTenant.get(tenantB)).toBe('Other tenant address');
  });
});
