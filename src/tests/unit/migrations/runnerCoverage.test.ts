import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const MIGRATIONS_DIR = join(process.cwd(), 'supabase', 'migrations');
const RUNNER = join(process.cwd(), 'scripts', 'apply_migrations.mjs');
const COVER_FROM = '20260914000000';

function runnerFiles(): string[] {
  const src = readFileSync(RUNNER, 'utf8');
  const match = src.match(/const\s+files\s*=\s*\[([\s\S]*?)\]/);
  if (!match) throw new Error('files array not found in apply_migrations.mjs');
  return [...match[1].matchAll(/'([^']+\.sql)'/g)].map((m) =>
    m[1].replace(/^supabase\/migrations\//, '')
  );
}

describe('CS-04 — migration runner covers all hardening migrations', () => {
  const onDisk = readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql') && f >= COVER_FROM)
    .sort();
  const inRunner = runnerFiles();

  it('parses the runner allowlist', () => {
    expect(inRunner.length).toBeGreaterThan(10);
  });

  it('every migration >= 20260914000000 is in the runner allowlist', () => {
    const missing = onDisk.filter((f) => !inRunner.includes(f));
    expect(missing, `runner missing: ${missing.join(', ')}`).toEqual([]);
  });

  it('runner contains no files that do not exist on disk', () => {
    const ghost = inRunner.filter((f) => !onDisk.includes(f) && f >= COVER_FROM);
    expect(ghost, `runner lists nonexistent: ${ghost.join(', ')}`).toEqual([]);
  });

  it('runner entries are in chronological order', () => {
    expect(inRunner).toEqual([...inRunner].sort());
  });
});
