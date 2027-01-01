import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const gate = readFileSync(
  join(process.cwd(), 'scripts', 'check-tenant-scoping.mjs'),
  'utf8',
);

describe('#223 — dish_ratings is registered in the static tenant-scoping gate', () => {
  it('registers dish_ratings as a tenant table in both the gate and tenantDb', () => {
    const tables = /const TENANT_TABLES = \[([\s\S]*?)\];/.exec(gate)?.[1] ?? '';
    expect(tables).toContain("'dish_ratings'");

    const tenantDbSource = readFileSync(
      join(process.cwd(), 'src', 'lib', 'tenantDb.ts'),
      'utf8',
    );
    expect(tenantDbSource).toContain("'dish_ratings'");
  });

  it('registers get_dish_rating_stats as a tenant RPC in both the gate and tenantDb', () => {
    const rpcs = /const TENANT_RPCS = \[([\s\S]*?)\];/.exec(gate)?.[1] ?? '';
    expect(rpcs).toContain("'get_dish_rating_stats'");

    const tenantDbSource = readFileSync(
      join(process.cwd(), 'src', 'lib', 'tenantDb.ts'),
      'utf8',
    );
    expect(tenantDbSource).toContain("'get_dish_rating_stats'");
  });

  it('removes ratingActions from the tenant-scoping debt allowlist', () => {
    const debt = /const DEBT_ALLOWLIST = new Map\(\[([\s\S]*?)\]\);/.exec(gate)?.[1] ?? '';
    expect(debt).not.toContain('ratingActions.ts');
  });
});
