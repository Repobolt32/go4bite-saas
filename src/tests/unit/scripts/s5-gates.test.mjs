import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  S5_TENANT_READ_FILES,
  findS5TenantHelperViolations,
  runS5TenantHelperGate,
} from '../../../../scripts/lib/s5-gates.mjs';

const roots = [];

function fixture(files) {
  const root = mkdtempSync(join(tmpdir(), 's5-gates-'));
  roots.push(root);
  for (const [rel, text] of Object.entries(files)) {
    const full = join(root, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, text);
  }
  return root;
}

function contains(list, needle) {
  return list.some((entry) => entry.includes(needle));
}

afterEach(() => {
  while (roots.length) rmSync(roots.pop(), { recursive: true, force: true });
});

describe('S5-01 fail-closed tenant-helper gate', () => {
  it('lists the admin/owner read files it guards', () => {
    expect(S5_TENANT_READ_FILES).toContain('src/app/actions/reportActions.ts');
    expect(S5_TENANT_READ_FILES).toContain('src/app/actions/ownerActions.ts');
    expect(S5_TENANT_READ_FILES).toContain('src/lib/adminReadRoute.ts');
    expect(S5_TENANT_READ_FILES).toContain('src/app/admin/orders/page.tsx');
  });

  it('passes a clean tenant-scoped reader', () => {
    const root = fixture({
      'src/lib/ownerOrdersRead.ts': [
        'export async function readOwnerOrders(tenantId: string) {',
        "  return supabaseAdmin.from('orders').select('*').eq('restaurant_id', tenantId);",
        '}',
      ].join('\n'),
    });

    expect(runS5TenantHelperGate(root)).toEqual([]);
  });

  it('fails on a nullable tenantId parameter', () => {
    const root = fixture({
      'src/lib/ownerOrdersRead.ts': [
        'export async function readOwnerOrders(tenantId: string | null) {',
        "  return supabaseAdmin.from('orders').select('*').eq('restaurant_id', tenantId);",
        '}',
      ].join('\n'),
    });

    const offenders = runS5TenantHelperGate(root);
    expect(contains(offenders, 'src/lib/ownerOrdersRead.ts:1 (nullable tenantId)')).toBe(true);
  });

  it('fails on an optional tenantId parameter', () => {
    const root = fixture({
      'src/lib/ownerOrderDetailsRead.ts': 'export async function readPickup(orderId: string, tenantId?: string) {}',
    });

    const offenders = runS5TenantHelperGate(root);
    expect(contains(offenders, 'src/lib/ownerOrderDetailsRead.ts:1 (nullable tenantId)')).toBe(
      true,
    );
  });

  it('fails on an if (tenantId) guard around the tenant filter', () => {
    const root = fixture({
      'src/lib/ownerOrdersRead.ts': [
        'export async function readOwnerOrders(tenantId: string) {',
        "  let query = supabaseAdmin.from('orders').select('*');",
        "  if (tenantId) query = query.eq('restaurant_id', tenantId);",
        '  return query;',
        '}',
      ].join('\n'),
    });

    const offenders = runS5TenantHelperGate(root);
    expect(contains(offenders, 'src/lib/ownerOrdersRead.ts:3 (conditional tenant guard)')).toBe(
      true,
    );
  });

  it('fails on a path-tenant ternary that falls back to null', () => {
    const root = fixture({
      'src/lib/ownerOrdersRead.ts': [
        'export async function readOwnerOrders(requestTenant: { kind: string; tenant?: { id: string } }) {',
        "  const tenantId = requestTenant.kind === 'path' ? requestTenant.tenant!.id : null;",
        "  return supabaseAdmin.from('orders').select('*').eq('restaurant_id', tenantId);",
        '}',
      ].join('\n'),
    });

    const offenders = runS5TenantHelperGate(root);
    expect(
      contains(offenders, 'src/lib/ownerOrdersRead.ts:2 (path tenant may fall back to null)'),
    ).toBe(true);
  });

  it('fails on a conditional restaurant_id filter', () => {
    const root = fixture({
      'src/lib/ownerOrdersRead.ts': [
        'export async function readOwnerOrders(tenantId: string) {',
        "  const query = tenantId ? supabaseAdmin.from('orders').select('*').eq('restaurant_id', tenantId) : supabaseAdmin.from('orders').select('*');",
        '  return query;',
        '}',
      ].join('\n'),
    });

    const offenders = runS5TenantHelperGate(root);
    expect(
      contains(offenders, 'src/lib/ownerOrdersRead.ts:2 (conditional restaurant_id filter)'),
    ).toBe(true);
  });

  it('fails when a tenant reader drops its unconditional restaurant_id filter', () => {
    const root = fixture({
      'src/lib/ownerOrdersRead.ts': [
        'export async function readOwnerOrders(tenantId: string) {',
        "  return supabaseAdmin.from('orders').select('*');",
        '}',
      ].join('\n'),
    });

    const offenders = runS5TenantHelperGate(root);
    expect(
      contains(
        offenders,
        'src/lib/ownerOrdersRead.ts (missing unconditional restaurant_id filter: 0/1)',
      ),
    ).toBe(true);
  });

  it('passes on the repository itself', () => {
    expect(findS5TenantHelperViolations([])).toEqual([]);
    expect(runS5TenantHelperGate(process.cwd())).toEqual([]);
  });

  it('is wired into verify:static through check-tenant-scoping.mjs', () => {
    const script = readFileSync(join(process.cwd(), 'scripts/check-tenant-scoping.mjs'), 'utf8');
    expect(script).toContain('runS5TenantHelperGate');
    expect(script).toContain('runS5TenantHelperGate(root)');
  });
});
