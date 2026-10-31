import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import os from 'node:os';
import fs from 'node:fs';

const MIGRATIONS_DIR = join(process.cwd(), 'supabase', 'migrations');

function readMigration(name: string): string {
  return readFileSync(join(MIGRATIONS_DIR, name), 'utf8');
}

describe('HUNT-021 — fresh-DB bootstrap', () => {
  it('earliest stub creates every column it alters (status)', () => {
    const sql = readMigration('20260417205730_rider_phone_routing.sql');
    const createBlock = /CREATE TABLE[\s\S]*?\([\s\S]*?\);/i.exec(sql)?.[0] ?? '';
    expect(createBlock).toMatch(/status/i);
  });

  it('bootstrap migration creates the base tables before first ALTER', () => {
    const names = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
    const bootstrap = names.find((n) => /bootstrap_base_tables/i.test(n));
    expect(bootstrap).toBeTruthy();
    // go4bite clone model: 00000000000000_baseline.sql always applies first;
    // bootstrap must be the first migration after it.
    const nonBaseline = names.filter((n) => !n.startsWith('00000000000000'));
    expect(nonBaseline.indexOf(bootstrap!)).toBe(0);
    const sql = readMigration(bootstrap!);
    for (const table of ['orders', 'menu_items', 'categories', 'customers', 'app_settings']) {
      expect(sql).toMatch(new RegExp(`CREATE TABLE IF NOT EXISTS public\\.${table}`, 'i'));
    }
  });

  it('from-zero replay of all migrations completes with 0 failures', async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { replay } = require('../../../../scripts/replay-migrations.js') as {
      replay: (args: { dir: string; client: { query: (sql: string) => Promise<unknown> } }) => Promise<{ applied: number; total: number }>;
    };
    const { default: EmbeddedPostgres } = await import('embedded-postgres');
    const { Client } = await import('pg');
    const dataDir = fs.mkdtempSync(join(os.tmpdir(), 'parity-replay-test-'));
    const port = 55711 + Math.floor(Math.random() * 500);
    const pg = new EmbeddedPostgres({ databaseDir: dataDir, port, user: 'postgres', password: 'postgres', persistent: false, initdbFlags: ['--encoding=UTF8'] });
    await pg.initialise();
    await pg.start();
    // Windows defaults to WIN1252 client encoding; migrations are UTF-8 (box-drawing chars).
    process.env.PGCLIENTENCODING = 'utf8';
    const client = new Client({ host: '127.0.0.1', port, user: 'postgres', password: 'postgres', database: 'postgres' });
    await client.connect();
    try {
      const { applied, total } = await replay({ dir: MIGRATIONS_DIR, client });
      expect(total).toBeGreaterThan(50);
      expect(applied).toBe(total);

      // P14: a table created after all migrations must be deny-by-default for
      // the public client roles. The old default ACL granted anon SELECT to
      // every future table, so this canary was world-readable without RLS.
      await client.query('CREATE TABLE public.vc_canary (id integer primary key, secret text)');
      await client.query("INSERT INTO public.vc_canary (id, secret) VALUES (1, 'pii')");
      await client.query('CREATE SEQUENCE public.vc_canary_seq');

      await client.query('SET ROLE anon');
      try {
        await expect(
          client.query('SELECT secret FROM public.vc_canary'),
        ).rejects.toThrow(/permission denied/i);
        await expect(
          client.query("SELECT nextval('public.vc_canary_seq')"),
        ).rejects.toThrow(/permission denied/i);
      } finally {
        await client.query('RESET ROLE');
      }

      const defaultAcl = await client.query<{ count: string }>(`
        SELECT count(*)::text AS count
          FROM pg_default_acl d
          JOIN pg_namespace n ON n.oid = d.defaclnamespace
         WHERE n.nspname = 'public'
           AND d.defaclobjtype IN ('r', 'S')
           AND EXISTS (
             SELECT 1
               FROM aclexplode(d.defaclacl) e
               JOIN pg_roles r ON r.oid = e.grantee
              WHERE r.rolname IN ('anon', 'authenticated')
           )
      `);
      expect(defaultAcl.rows[0]?.count).toBe('0');
    } finally {
      await client.end().catch(() => {});
      await pg.stop().catch(() => {});
      // Windows: PG still holds lock briefly after stop — retry/ignore.
      for (let i = 0; i < 5; i++) {
        try {
          fs.rmSync(dataDir, { recursive: true, force: true });
          break;
        } catch {
          await new Promise((r) => setTimeout(r, 400 * (i + 1)));
          if (i === 4) {
            try { fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 3 } as unknown as { recursive: boolean; force: boolean }); } catch {}
          }
        }
      }
    }
  }, 300000);
});
