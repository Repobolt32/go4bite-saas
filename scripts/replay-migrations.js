// HUNT-021: from-zero replay of every migration on embedded Postgres.
//
// In-memory-only rewrites (repo migrations are NEVER edited):
//   - `CREATE EXTENSION [IF NOT EXISTS] pg_cron` -> no-op (stock PG has no pg_cron)
//   - `SELECT cron.schedule(...)`               -> no-op SELECT 1
//   - preamble stubs the Supabase `auth` schema: auth.role() / auth.uid()
// Recorded route: in-memory stub (Docker/Supabase-local unavailable here).
//
// Usage: node scripts/replay-migrations.js [--dir supabase/migrations]
// Exit 0 with "REPLAY-OK" when all files apply with 0 failures; otherwise
// prints the first failing file + statement and exits 1.

const fs = require('fs');
const os = require('os');
const path = require('path');

const PREAMBLE = `
CREATE SCHEMA IF NOT EXISTS auth;
CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql AS $$ SELECT 'service_role' $$;
CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT NULL::uuid $$;
CREATE OR REPLACE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql AS $$ SELECT '{}'::jsonb $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN; END IF;
END $$;
CREATE SCHEMA IF NOT EXISTS storage;
CREATE TABLE IF NOT EXISTS storage.buckets (
  id text primary key,
  name text not null,
  public boolean default false,
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);
CREATE TABLE IF NOT EXISTS storage.objects (
  id uuid primary key default gen_random_uuid(),
  bucket_id text,
  name text,
  owner uuid,
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);
`.trim();

function rewriteForReplay(sql) {
  return sql
    .replace(/^﻿/, '')
    .split('\n')
    .map((line) =>
      /CREATE\s+EXTENSION/i.test(line) && /pg_cron/i.test(line)
        ? '-- replay-stub: pg_cron unavailable in stock PG'
        : line
    )
    .join('\n')
    // Neutralize DO-block pg_cron guards; keep other DO blocks intact.
    .replace(/DO\s*\$\$[\s\S]*?END\s*\$\$;/gi, (m) => (/cron\./i.test(m) ? 'SELECT 1;' : m))
    // cron.schedule calls end with "\n);" on its own line; match to there so
    // string args containing ");" (e.g. 'SELECT f();') are not cut mid-literal.
    .replace(/SELECT\s+cron\.schedule\s*\([\s\S]*?\n\);/gi, 'SELECT 1;');
}

function listMigrations(dir) {
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort()
    .map((f) => path.join(dir, f));
}

async function replay({ dir, client }) {
  await client.query(PREAMBLE);
  const files = listMigrations(dir);
  let applied = 0;
  for (const file of files) {
    const raw = fs.readFileSync(file, 'utf8');
    try {
      await client.query(rewriteForReplay(raw));
      applied++;
    } catch (err) {
      err.replayFile = path.basename(file);
      throw err;
    }
  }
  return { applied, total: files.length };
}

async function main() {
  const dir = path.resolve(process.argv[2] || 'supabase/migrations');
  const { default: EmbeddedPostgres } = await import('embedded-postgres');
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'go4bite-replay-'));
  const port = 55481 + Math.floor(Math.random() * 1000);
  const pg = new EmbeddedPostgres({ databaseDir: dataDir, port, user: 'postgres', password: 'postgres', persistent: false, initdbFlags: ['--encoding=UTF8'] });
  await pg.initialise();
  await pg.start();
  const { Client } = require('pg');
  const client = new Client({ host: '127.0.0.1', port, user: 'postgres', password: 'postgres', database: 'postgres' });
  await client.connect();
  try {
    const { applied, total } = await replay({ dir, client });
    console.log(`REPLAY-OK: ${applied}/${total} migrations applied with 0 failures (in-memory pg_cron/auth stubs)`);
  } catch (err) {
    console.error(`REPLAY-FAIL: ${err.replayFile || '?'}: ${err.message.split('\n')[0]}`);
    process.exitCode = 1;
  } finally {
    await client.end().catch(() => {});
    await pg.stop().catch(() => {});
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error(`REPLAY-ERROR: ${err.message}`);
    process.exitCode = 1;
  });
}

module.exports = { replay, rewriteForReplay, PREAMBLE };
