// Apply pending supabase/migrations/*.sql files to SUPABASE_DB_URL.
//
// Records applied versions in supabase_migrations.schema_migrations (the table
// Supabase CLI uses, so `supabase migration list` / `supabase db push` agree
// with what CI applied). Fails closed when the tracking table is missing: a
// fresh database is bootstrapped once with `supabase db push`, never by
// blindly replaying every historical migration here.
//
// Git-tracked migration files are used when available so an untracked local
// WIP migration is never pushed to the shared database.

import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import * as dotenv from 'dotenv';

dotenv.config();

const root = process.cwd();
const migrationsDir = path.join(root, 'supabase', 'migrations');

function listMigrationFiles() {
  let names;
  try {
    names = [
      ...new Set(
        execFileSync('git', ['ls-files', '-z', '--', 'supabase/migrations'], {
          cwd: root,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore'],
        })
          .split('\0')
          .filter((f) => f.startsWith('supabase/migrations/') && f.endsWith('.sql'))
          .map((f) => path.basename(f))
      ),
    ];
  } catch {
    names = readdirSync(migrationsDir).filter((f) => f.endsWith('.sql'));
  }
  return names.sort().map((name) => {
    const match = /^(\d+)_(.+)\.sql$/.exec(name);
    if (!match) throw new Error(`Unrecognized migration filename: ${name}`);
    return { name, version: match[1], migrationName: match[2] };
  });
}

const rawUrl = process.env.SUPABASE_DB_URL;
if (!rawUrl) {
  console.error('SUPABASE_DB_URL is missing (set it in the environment or .env)');
  process.exit(1);
}

// 6543 pooler workaround per supabase/CONNECTION-ISSUE.md: 5432 TLS often hangs
const dbUrl = rawUrl.includes(':5432') ? rawUrl.replace(':5432', ':6543') : rawUrl;
const client = new pg.Client({
  connectionString: dbUrl,
  ssl: { rejectUnauthorized: false },
});

async function main() {
  await client.connect();

  const reg = await client.query(
    "select to_regclass('supabase_migrations.schema_migrations') as t"
  );
  if (!reg.rows[0].t) {
    console.error(
      '[migrate] supabase_migrations.schema_migrations does not exist; bootstrap the database with `supabase db push` first.'
    );
    process.exitCode = 1;
    return;
  }

  const appliedRows = await client.query(
    'select version from supabase_migrations.schema_migrations'
  );
  const applied = new Set(appliedRows.rows.map((r) => String(r.version)));
  const migrations = listMigrationFiles();
  const pending = migrations.filter((m) => !applied.has(m.version));

  console.log(
    `[migrate] ${applied.size} applied, ${pending.length} pending (${migrations.length} tracked files)`
  );

  for (const migration of pending) {
    const sql = readFileSync(path.join(migrationsDir, migration.name), 'utf8');
    try {
      await client.query('BEGIN');
      await client.query(sql);
      await client.query(
        'insert into supabase_migrations.schema_migrations (version, name, statements) values ($1, $2, $3)',
        [migration.version, migration.migrationName, [sql]]
      );
      await client.query('COMMIT');
      console.log(`[migrate] applied ${migration.name}`);
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      console.error(
        `[migrate] FAILED ${migration.name}: ${String(error.message).split('\n')[0]}`
      );
      process.exitCode = 1;
      return;
    }
  }
}

try {
  await main();
} catch (error) {
  console.error(`[migrate] error: ${String(error.message).split('\n')[0]}`);
  process.exitCode = 1;
} finally {
  await client.end().catch(() => {});
}
