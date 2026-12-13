import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const MIGRATIONS_DIR = join(process.cwd(), 'supabase', 'migrations');
const AUDIT_DOC = join(process.cwd(), 'docs', 'SECURITY-DEFINER-AUDIT.md');

/** Names of functions created with SECURITY DEFINER anywhere in the migrations. */
function secdefFunctionNames(): string[] {
  const names = new Set<string>();
  for (const file of readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql'))) {
    const sql = readFileSync(join(MIGRATIONS_DIR, file), 'utf8');
    const re = /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(?:public\.)?(\w+)\s*\([^)]*\)/gi;
    for (const m of sql.matchAll(re)) {
      const headerStart = m.index! + m[0].length;
      const rest = sql.slice(headerStart);
      const asRel = rest.search(/AS\s+\$\$/i);
      const header = asRel >= 0 ? rest.slice(0, asRel) : rest.slice(0, 400);
      if (/SECURITY\s+DEFINER/i.test(header)) names.add(m[1]);
    }
  }
  return [...names].sort();
}

/** Function names listed in the audit doc's markdown table. */
function auditedFunctionNames(): Set<string> {
  const doc = readFileSync(AUDIT_DOC, 'utf8');
  const names = new Set<string>();
  for (const line of doc.split('\n')) {
    const m = /^\|\s*`([a-z0-9_]+)`\s*\|/.exec(line);
    if (m) names.add(m[1]);
  }
  return names;
}

describe('S4-09 — every SECURITY DEFINER function is audited', () => {
  it('finds the security-definer inventory it is supposed to gate', () => {
    const names = secdefFunctionNames();
    expect(names.length).toBeGreaterThan(30);
    expect(names).toContain('auto_complete_stuck_orders');
    expect(names).toContain('force_close_stale_returns');
  });

  it('lists a classification row for every SECURITY DEFINER function', () => {
    const audited = auditedFunctionNames();
    const missing = secdefFunctionNames().filter((name) => !audited.has(name));
    expect(missing).toEqual([]);
  });

  it('documents the global and legacy exceptions explicitly', () => {
    const doc = readFileSync(AUDIT_DOC, 'utf8');
    for (const name of [
      'auto_reject_expired_orders',
      'purge_old_rider_locations',
      'increment_rider_settlement',
      'provision_tenant',
    ]) {
      const row = doc
        .split('\n')
        .find((line) => line.startsWith(`| \`${name}\``));
      expect(row, `missing audit row for ${name}`).toBeTruthy();
      expect(row).toMatch(/global|legacy-only/i);
    }
  });
});
