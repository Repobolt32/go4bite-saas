/**
 * Embedded-Postgres harness for migration invariant tests.
 *
 * Replays every migration in `supabase/migrations` into a throwaway local
 * Postgres, then hands you a connected `pg` client. This is the sanctioned way
 * to assert schema/constraint/trigger behaviour — never `readFileSync` + regex
 * on migration SQL (pre-existing allowlisted files are grandfathered).
 *
 * Example:
 * ```ts
 * const pg = await startEmbeddedPostgres({ prefix: 'my-invariant-' });
 * try {
 *   const { applied, total } = await replayAllMigrations(pg.client);
 *   // query pg.client ...
 * } finally {
 *   await pg.stop();
 * }
 * ```
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import os from 'node:os';
import type { Client } from 'pg';

const require = createRequire(import.meta.url);

export interface EmbeddedPgHandle {
  port: number;
  dataDir: string;
  client: Client;
  stop(): Promise<void>;
}

export interface StartEmbeddedPgOptions {
  /** temp dir prefix (default: `go4bite-migration-test-`) */
  prefix?: string;
  /** random port is `portBase + floor(random * 500)` (default: 55711) */
  portBase?: number;
}

export async function startEmbeddedPostgres(
  opts: StartEmbeddedPgOptions = {},
): Promise<EmbeddedPgHandle> {
  const prefix = opts.prefix ?? 'go4bite-migration-test-';
  const portBase = opts.portBase ?? 55711;
  const { default: EmbeddedPostgres } = await import('embedded-postgres');
  const { Client: PgClient } = await import('pg');

  const dataDir = mkdtempSync(join(os.tmpdir(), prefix));
  const port = portBase + Math.floor(Math.random() * 500);
  const pg = new EmbeddedPostgres({
    databaseDir: dataDir,
    port,
    user: 'postgres',
    password: 'postgres',
    persistent: false,
    initdbFlags: ['--encoding=UTF8'],
  });

  try {
    await pg.initialise();
    await pg.start();
  } catch (err) {
    console.error(`[embeddedPg] failed to start on port ${port} (dataDir ${dataDir}):`, err);
    throw err;
  }

  // Windows defaults to WIN1252 client encoding; migrations are UTF-8 (box-drawing chars).
  process.env.PGCLIENTENCODING = 'utf8';
  const client = new PgClient({
    host: '127.0.0.1',
    port,
    user: 'postgres',
    password: 'postgres',
    database: 'postgres',
  });
  await client.connect();

  let stopped = false;
  return {
    port,
    dataDir,
    client,
    async stop() {
      if (stopped) return;
      stopped = true;
      await client.end().catch(() => {});
      await pg.stop().catch(() => {});
      // Windows: PG still holds a lock briefly after stop — retry/ignore.
      for (let i = 0; i < 5; i++) {
        try {
          rmSync(dataDir, { recursive: true, force: true });
          break;
        } catch {
          await new Promise((r) => setTimeout(r, 400 * (i + 1)));
          if (i === 4) {
            try {
              rmSync(dataDir, { recursive: true, force: true, maxRetries: 3 });
            } catch {
              /* temp dir left behind on Windows lock contention */
            }
          }
        }
      }
    },
  };
}

export interface ReplayResult {
  applied: number;
  total: number;
}

/** Replays all migrations in `supabase/migrations` against the embedded client. */
export async function replayAllMigrations(
  client: { query: (sql: string) => Promise<unknown> },
): Promise<ReplayResult> {
  const { replay } = require('../../../../../scripts/replay-migrations.js') as {
    replay: (args: { dir: string; client: { query: (sql: string) => Promise<unknown> } }) => Promise<ReplayResult>;
  };
  return replay({ dir: join(process.cwd(), 'supabase', 'migrations'), client });
}
