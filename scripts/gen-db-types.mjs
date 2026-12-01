#!/usr/bin/env node
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const OUT_FILE = path.resolve(process.cwd(), 'src/types/database.types.ts');
const MIGRATIONS_DIR = path.resolve(process.cwd(), 'supabase/migrations');

function parseDbUrlArg(argv) {
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--db-url' && argv[i + 1]) return argv[i + 1];
    if (argv[i].startsWith('--db-url=')) return argv[i].slice('--db-url='.length);
  }
  return process.env.IMPORT_DB_URL?.trim() || null;
}

function generateFromUrl(dbUrl) {
  const cmd = `npx supabase gen types --lang=typescript --schema=public --remote=${JSON.stringify(dbUrl)}`;
  const raw = execSync(cmd, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 20 * 1024 * 1024,
  });
  return raw.replace(/\r\n/g, '\n');
}

async function generateFromEmbeddedPostgres() {
  const { default: EmbeddedPostgres } = await import('embedded-postgres');
  const { Client } = await import('pg');
  const { replay } = require('./replay-migrations.js');

  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'go4bite-db-types-'));
  const port = 55900 + Math.floor(Math.random() * 500);
  const pg = new EmbeddedPostgres({
    databaseDir: dataDir,
    port,
    user: 'postgres',
    password: 'postgres',
    persistent: false,
    initdbFlags: ['--encoding=UTF8'],
  });

  await pg.initialise();
  await pg.start();
  process.env.PGCLIENTENCODING = 'utf8';

  const client = new Client({
    host: '127.0.0.1',
    port,
    user: 'postgres',
    password: 'postgres',
    database: 'postgres',
  });
  await client.connect();

  try {
    const { applied, total } = await replay({ dir: MIGRATIONS_DIR, client });
    console.log(`Replayed ${applied}/${total} migrations into embedded Postgres.`);
    return generateFromUrl(`postgresql://postgres:postgres@127.0.0.1:${port}/postgres`);
  } finally {
    await client.end().catch(() => {});
    await pg.stop().catch(() => {});
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

async function main() {
  const explicitUrl = parseDbUrlArg(process.argv.slice(2));
  const typesSource = explicitUrl
    ? generateFromUrl(explicitUrl)
    : await generateFromEmbeddedPostgres();

  if (!typesSource.includes('export type Database')) {
    throw new Error('Generated types output did not contain `export type Database`.');
  }

  fs.writeFileSync(OUT_FILE, typesSource, 'utf8');
  console.log(`Wrote ${path.relative(process.cwd(), OUT_FILE)} (${typesSource.split('\n').length} lines).`);
}

main().catch((err) => {
  console.error('db:types failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
