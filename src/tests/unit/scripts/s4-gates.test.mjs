import { afterEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  runLegacyAuthGate,
  runTokenMintGate,
  runPaymentSecretGate,
  runMembershipReadGate,
  runReservedSlugGate,
} from '../../../../scripts/lib/s4-gates.mjs';

// Assembled at runtime so this test file does not trip the gates it exercises
// if the scan roots ever widen to include tests.
const LEGACY_TABLE = ['owner', 'credentials'].join('_');
const LEGACY_PASSWORD = ['ADMIN', 'PASSWORD'].join('_');

const roots = [];

function fixture(files) {
  const root = mkdtempSync(join(tmpdir(), 's4-gates-'));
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

describe('S4-10 legacy auth gate', () => {
  it('fails on an owner_credentials read or ADMIN_PASSWORD reference in SaaS code', () => {
    const root = fixture({
      'src/app/actions/ownerActions.ts': [
        `const { data } = await supabaseAdmin.from('${LEGACY_TABLE}').select('*');`,
        `const fallback = process.env.${LEGACY_PASSWORD};`,
      ].join('\n'),
    });

    const offenders = runLegacyAuthGate(root);
    expect(offenders).toEqual(['src/app/actions/ownerActions.ts:1']);
  });

  it('allows migrations, tests, and the generated schema types', () => {
    const root = fixture({
      'src/tests/unit/actions/legacy.test.ts': `process.env.${LEGACY_PASSWORD} = 'x';`,
      'src/types/database.types.ts': `"${LEGACY_TABLE}": { Row: {} }, "${['admin', 'session', 'state'].join('_')}": {}`,
      'supabase/migrations/20261004000000_owner_credentials.sql': `select * from ${LEGACY_TABLE};`,
    });

    expect(runLegacyAuthGate(root)).toEqual([]);
  });

  it('passes on the repository itself', () => {
    expect(runLegacyAuthGate(process.cwd())).toEqual([]);
  });
});

describe('S4-10 admin/platform token minting gate', () => {
  const AUTH_SOURCE = `
import { SignJWT } from 'jose';
export async function signAdminSession(claims) {
  return new SignJWT({
    role: 'admin',
    sub: claims.accountId,
    restaurant_id: claims.tenantId,
    tv: claims.membershipTokenVersion,
    atv: claims.accountTokenVersion,
  }).sign('key');
}
`;

  it('allows the auth module to mint a fully-claimed admin token', () => {
    const root = fixture({ 'src/lib/auth.ts': AUTH_SOURCE });
    expect(runTokenMintGate(root)).toEqual([]);
  });

  it('fails when another module hand-rolls an admin token', () => {
    const root = fixture({
      'src/lib/auth.ts': AUTH_SOURCE,
      'src/app/actions/orderActions.ts': [
        `import { SignJWT } from 'jose';`,
        `export async function mint() {`,
        `  return new SignJWT({ role: 'admin', sub: 'a', restaurant_id: 'r', tv: 0, atv: 0 })`,
        `    .setAudience('go4bite:admin')`,
        `    .sign('key');`,
        `}`,
      ].join('\n'),
    });

    const offenders = runTokenMintGate(root);
    expect(contains(offenders, 'src/app/actions/orderActions.ts:3')).toBe(true);
  });

  it('fails when a non-auth action calls a session signer', () => {
    const root = fixture({
      'src/lib/auth.ts': AUTH_SOURCE,
      'src/app/actions/menuActions.ts': `const token = await signPlatformSession({ accountId, tokenVersion: 0 });`,
    });

    const offenders = runTokenMintGate(root);
    expect(contains(offenders, 'src/app/actions/menuActions.ts:1')).toBe(true);
  });

  it('fails when the admin token drops the restaurant, membership, or account claim', () => {
    const root = fixture({
      'src/lib/auth.ts': AUTH_SOURCE.replace('    atv: claims.accountTokenVersion,\n', ''),
    });

    const offenders = runTokenMintGate(root);
    expect(offenders).toEqual([
      'src/lib/auth.ts (signAdminSession is missing the atv claim)',
    ]);
  });

  it('passes on the repository itself', () => {
    expect(runTokenMintGate(process.cwd())).toEqual([]);
  });
});

describe('S4-10 payment secret gate', () => {
  it('allows the payment-credentials module to touch the secret columns', () => {
    const root = fixture({
      'src/lib/razorpayCredentials.ts': `.select('razorpay_key_id, razorpay_key_secret, webhook_secret')`,
      'src/app/actions/paymentSettingsActions.ts': `upsert({ razorpay_key_secret: sealed, webhook_secret: sealed });`,
      'src/types/database.types.ts': `"webhook_secret": string | null;`,
    });

    expect(runPaymentSecretGate(root)).toEqual([]);
  });

  it('fails when another module reads a payment secret column', () => {
    const root = fixture({
      'src/app/actions/ownerActions.ts': [
        `export async function leak() {`,
        `  return supabaseAdmin.from('restaurant_payment_settings').select('webhook_secret');`,
        `}`,
      ].join('\n'),
    });

    const offenders = runPaymentSecretGate(root);
    expect(offenders).toEqual(['src/app/actions/ownerActions.ts:2']);
  });

  it('passes on the repository itself', () => {
    expect(runPaymentSecretGate(process.cwd())).toEqual([]);
  });
});

describe('S4-10 cross-tenant membership gate', () => {
  it('allows the auth module switcher/revocation read', () => {
    const root = fixture({
      'src/app/actions/authActions.ts': [
        `const { data } = await supabaseAdmin`,
        `  .from('restaurant_members')`,
        `  .select('restaurant_id')`,
        `  .eq('account_id', accountId);`,
      ].join('\n'),
      'src/lib/auth.ts': `const { data } = await tenantDb(tenant.id).select('restaurant_members', 'role');`,
    });

    expect(runMembershipReadGate(root)).toEqual([]);
  });

  it('fails on an unallowlisted direct membership read', () => {
    const root = fixture({
      'src/app/actions/ownerActions.ts': `const { data } = await supabaseAdmin.from('restaurant_members').select('*');`,
    });

    const offenders = runMembershipReadGate(root);
    expect(offenders).toEqual(['src/app/actions/ownerActions.ts:1']);
  });

  it('passes on the repository itself', () => {
    expect(runMembershipReadGate(process.cwd())).toEqual([]);
  });
});

describe('S4-10 reserved-slug gate', () => {
  const CANONICAL = `export const RESERVED_SLUGS: ReadonlySet<string> = new Set([
  'admin',
  'checkout',
  'platform',
  'rider',
  'api',
]);`;

  it('passes with the single canonical definition that lists /platform', () => {
    const root = fixture({ 'src/lib/tenantSlug.ts': CANONICAL });
    expect(runReservedSlugGate(root)).toEqual([]);
  });

  it('fails when the canonical definition omits /platform', () => {
    const root = fixture({
      'src/lib/tenantSlug.ts': CANONICAL.replace("  'platform',\n", ''),
    });

    expect(runReservedSlugGate(root)).toEqual([
      "src/lib/tenantSlug.ts (RESERVED_SLUGS does not list 'platform')",
    ]);
  });

  it('fails on a second RESERVED_SLUGS definition', () => {
    const root = fixture({
      'src/lib/tenantSlug.ts': CANONICAL,
      'src/lib/routes.ts': `export const RESERVED_SLUGS = new Set(['admin', 'platform']);`,
    });

    const offenders = runReservedSlugGate(root);
    expect(contains(offenders, 'src/lib/routes.ts (second RESERVED_SLUGS definition)')).toBe(
      true,
    );
  });

  it('fails on a second hardcoded reserved-slug list', () => {
    const root = fixture({
      'src/lib/tenantSlug.ts': CANONICAL,
      'src/lib/routes.ts': `const tenantRoutes = ['admin', 'checkout', 'platform'];`,
    });

    const offenders = runReservedSlugGate(root);
    expect(contains(offenders, 'src/lib/routes.ts:1 (second hardcoded reserved-slug list)')).toBe(
      true,
    );
  });

  it('passes on the repository itself', () => {
    expect(runReservedSlugGate(process.cwd())).toEqual([]);
  });

  it('is wired into verify:static through check-tenant-scoping.mjs', () => {
    const script = readFileSync(
      join(process.cwd(), 'scripts/check-tenant-scoping.mjs'),
      'utf8',
    );
    for (const name of [
      'runLegacyAuthGate',
      'runTokenMintGate',
      'runPaymentSecretGate',
      'runMembershipReadGate',
      'runReservedSlugGate',
    ]) {
      expect(script).toContain(name);
    }
  });
});

describe('D1 invoice tenant gates', () => {
  it('accepts scoped counter reads and allocator calls and rejects unscoped ones', () => {
    const root = fixture({});
    const repo = process.cwd();
    cpSync(join(repo, 'src'), join(root, 'src'), { recursive: true });
    cpSync(join(repo, 'supabase/migrations'), join(root, 'supabase/migrations'), { recursive: true });

    const source = join(root, 'src/invoiceGateFixture.ts');
    const gate = join(repo, 'scripts/check-tenant-scoping.mjs');
    const runGate = () => spawnSync(process.execPath, [gate], { cwd: root, encoding: 'utf8' });
    writeFileSync(source, `
      supabaseAdmin.from('invoice_fy_counters').select('*').eq('restaurant_id', tenantId);
      supabaseAdmin.rpc('allocate_order_invoice_number', { p_order_id: orderId, p_restaurant_id: tenantId });
    `);
    const scoped = runGate();
    expect(scoped.status, scoped.stderr).toBe(0);

    writeFileSync(source, `
      supabaseAdmin.from('invoice_fy_counters').select('*');
      supabaseAdmin.rpc('allocate_order_invoice_number', { p_order_id: orderId });
    `);
    const unscoped = runGate();
    expect(unscoped.status).toBe(1);
    expect(unscoped.stderr).toContain('invoiceGateFixture.ts:2 (invoice_fy_counters)');
    expect(unscoped.stderr).toContain('invoiceGateFixture.ts:3 (allocate_order_invoice_number)');
  }, 60_000);
});
