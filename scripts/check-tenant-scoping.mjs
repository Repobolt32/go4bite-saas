import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import {
  runLegacyAuthGate,
  runTokenMintGate,
  runPaymentSecretGate,
  runMembershipReadGate,
  runReservedSlugGate,
} from './lib/s4-gates.mjs';

const root = process.cwd();

const TENANT_TABLES = [
  'addon_groups',
  'addon_items',
  'attributes',
  // S2-10 batching: the audit row carries the batch's restaurant.
  'batches',
  'categories',
  'customers',
  // #223: dish ratings belong to one restaurant; aggregates are tenant-scoped.
  'dish_ratings',
  'invoice_fy_counters',
  'items',
  'menu_items',
  'offers',
  // S1 order graph: every order and its money/child rows belongs to one tenant.
  'order_daily_counters',
  'order_items',
  'order_pickup_codes',
  'order_returns',
  // S3/#214 customer-unavailable: reports and the call-attempt ledger are tenant-owned.
  'order_unreachable_call_attempts',
  'order_unreachable_reports',
  'orders',
  'payments',
  'restaurant_settings_v2',
  // #210: per-(restaurant_id, rider_id) penalty debt balance (debt scope diverges from upstream global rider column).
  'rider_debt_balances',
  // S2 rider membership: both tables carry restaurant_id.
  'rider_join_codes',
  'rider_memberships',
  // S2 location/rejection: rows carry the rider's active tenant.
  'rider_locations',
  'rider_offer_rejections',
  // S2 settlement: rows are keyed (restaurant_id, rider_id, week_start).
  'rider_settlements',
  // S4-02: memberships are tenant-owned; the switcher/revocation cross-tenant
  // read is the auth module's named allowlist exception (see S4 gate below).
  'restaurant_members',
  'taxes',
  'variations',
  // #216: customer-unavailable alert rows are tenant-owned.
  'whatsapp_outbox',
];

// The auth module's switcher and password-change revocation read an account's
// memberships across tenants. Every other access must go through tenantDb.
const AUTH_MEMBERSHIP_ALLOWLIST = new Set(['src/app/actions/authActions.ts']);

// Order-graph children that have no restaurant_id of their own. They are
// scoped through the parent order, so the gate accepts an `order_id` predicate
// or an `order_id` insert payload instead of `restaurant_id`.
const PARENT_SCOPED_TABLES = ['delivery_assignments', 'order_return_otps'];

// S2-12: every rider-surface RPC that takes the tenant must be in the
// allow-list AND be registered in tenantDb's RPC set, so a new tenant-aware RPC
// cannot be called without being registered through tenantDb (or explicitly
// passing p_restaurant_id). R13 derives the set from the migrations below.
const RIDER_RPC_SURFACE = /rider|membership|pickup|deliver|dispatch|settle|location|join_code/;

// Tenant RPCs must accept p_restaurant_id. S1-02 converted order creation; each
// later S1/S2 ticket adds its tenant-aware RPC here.
const TENANT_RPCS = [
  // Ticket #203: per-parcel pickup/dispatch, pickup-issue recovery,
  // batch-safe cancellation and legacy invalid-batch normalization.
  'cancel_order_batch_cleanup',
  'cancel_order_batch_cleanup_v2',
  'dispatch_order_pickup',
  'dispatch_order_pickup_v2',
  'normalize_invalid_prepickup_batch',
  'normalize_invalid_prepickup_batch_v2',
  'report_pickup_issue',
  'report_pickup_issue_v2',
  'verify_order_pickup_code',
  'verify_order_pickup_code_v2',
  // Ticket #202: automatic second-order batching acceptance.
  'accept_second_order_batch_v2',
  'allocate_order_invoice_number',
  // #216: customer-unavailable evidence + dispute RPCs.
  'attach_customer_unavailable_evidence',
  // S4-08: webhook replay ledger keyed (restaurant_id, event_id).
  'claim_webhook_event',
  'finalize_webhook_event',
  'create_order_with_items',
  'create_rider_join_code',
  'consume_recovery_otp',
  'deliver_order',
  'deliver_order_leave_at_door',
  'disconnect_rider_membership',
  'dispatch_pickup_order',
  'get_customer_unavailable_case',
  'get_dish_rating_stats',
  'get_pending_recovery_otp',
  'issue_recovery_otp',
  'list_expired_customer_unavailable_evidence',
  'mark_customer_reached',
  'mark_customer_unavailable_evidence_purged',
  'open_unreachable_report',
  'record_customer_arrival',
  'record_customer_call',
  'record_customer_call_attempt',
  'record_pickup_code_failure',
  'record_recovery_otp_failure',
  'record_rider_location',
  'record_unreachable_retry',
  'redeem_rider_join_code',
  'resolve_customer_unreachable',
  'set_customer_unavailable_dispute',
  'settle_rider_week',
  'start_customer_unavailable_wait',
  'verify_delivery_code',
  'verify_pickup_code',
];

// Pre-approved debt, each with its conversion phase. Converted in P2+; remove
// an entry in the same change that converts the file. Never add one without a
// phase label pointing at the REPORT §9 build order.
const DEBT_ALLOWLIST = new Map([
  ['src/app/actions/adminActions.ts', 'P2 (partial conversion)'],
  ['src/app/actions/menuActions.ts', 'P6 (delete unused action)'],
  ['src/app/actions/onboardingActions.ts', 'P4 (accounts/provisioning)'],
  ['src/app/actions/offerActions.ts', 'P2 (offers surface)'],
  ['src/app/actions/orderActions.ts', 'P2 (order graph)'],
  ['src/lib/pickupCode.ts', 'P3 (upsert writes restaurant_id; close is by order id)'],
  ['src/lib/tenantDb.ts', 'gatekeeper itself'],
]);

function walk(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else out.push(full);
  }
  return out;
}

function stripComments(line) {
  return line
    .replace(/\r$/, '')
    .replace(/\{\/\*.*?\*\/\s*$/, '')
    .replace(/\/\*.*?\*\//g, '')
    .replace(/\/\/.*/, '');
}

const failures = [];
function check(name, fn) {
  try {
    fn();
    console.log(`PASS ${name}`);
  } catch (error) {
    failures.push({ name, error });
    console.error(`FAIL ${name}: ${error.message}`);
  }
}

const sourceFiles = walk(join(root, 'src')).filter(
  (file) =>
    /\.(ts|tsx)$/.test(file) &&
    !file.includes(`${join('src', 'tests')}`) &&
    !file.includes('.test.')
);

const tablePattern = /supabaseAdmin\s*\.\s*from\(\s*['"]([a-z_0-9]+)['"]\s*\)/;
const scopedPattern =
  /\.eq\(\s*['"]restaurant_id['"]|\.in\(\s*['"]restaurant_id['"]|\.match\(\s*\{\s*restaurant_id/;
const parentReadPattern = /\.eq\(\s*['"]order_id['"]|\.in\(\s*['"]order_id['"]/;
const parentWritePattern =
  /\.eq\(\s*['"]order_id['"]|\.in\(\s*['"]order_id['"]|\border_id\s*:/;

function isTenantTable(name) {
  return TENANT_TABLES.includes(name) || PARENT_SCOPED_TABLES.includes(name);
}

check('R1: tenant-table reads/writes are filtered by restaurant_id (or the parent order)', () => {
  const offenders = [];
  for (const file of sourceFiles) {
    const rel = relative(root, file).split('\\').join('/');
    if (DEBT_ALLOWLIST.has(rel)) continue;
    const lines = readFileSync(file, 'utf8').split('\n').map(stripComments);
    lines.forEach((line, index) => {
      const match = tablePattern.exec(line);
      if (!match || !isTenantTable(match[1])) return;
      if (match[1] === 'restaurant_members' && AUTH_MEMBERSHIP_ALLOWLIST.has(rel)) return;
      const window = lines.slice(index, index + 10).join('\n');
      const isWrite = /\.(insert|upsert)\s*\(/.test(window);
      const scoped = PARENT_SCOPED_TABLES.includes(match[1])
        ? isWrite
          ? parentWritePattern
          : parentReadPattern
        : scopedPattern;
      if (!scoped.test(window)) {
        offenders.push(`${rel}:${index + 1} (${match[1]})`);
      }
    });
  }
  assert.deepEqual(offenders, []);
});

check('R2: tenant-table inserts inject restaurant_id (or the parent order)', () => {
  const offenders = [];
  for (const file of sourceFiles) {
    const rel = relative(root, file).split('\\').join('/');
    if (DEBT_ALLOWLIST.has(rel)) continue;
    const lines = readFileSync(file, 'utf8').split('\n').map(stripComments);
    lines.forEach((line, index) => {
      const match = tablePattern.exec(line);
      if (!match || !isTenantTable(match[1])) return;
      if (match[1] === 'restaurant_members' && AUTH_MEMBERSHIP_ALLOWLIST.has(rel)) return;
      const window = lines.slice(index, index + 10).join('\n');
      const isWrite = /\.(insert|upsert)\s*\(/.test(window);
      const scoped = PARENT_SCOPED_TABLES.includes(match[1])
        ? parentWritePattern
        : /restaurant_id/;
      if (isWrite && !scoped.test(window)) {
        offenders.push(`${rel}:${index + 1} (${match[1]})`);
      }
    });
  }
  assert.deepEqual(offenders, []);
});

check('R13: tenant-aware rider RPCs are in the allow-list and tenantDb', () => {
  const dir = join(root, 'supabase', 'migrations');
  const migrationSql = readdirSync(dir)
    .filter((name) => name.endsWith('.sql'))
    .sort()
    .map((name) => readFileSync(join(dir, name), 'utf8'))
    .join('\n');

  // Derive the rider-surface RPCs that take the tenant from the schema itself,
  // so a new one cannot slip past the hardcoded allow-list.
  const derived = new Set();
  const functionPattern =
    /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+public\.([a-z0-9_]+)\s*\(([\s\S]*?)\)\s*RETURNS/gi;
  for (const match of migrationSql.matchAll(functionPattern)) {
    const [, name, params] = match;
    if (RIDER_RPC_SURFACE.test(name) && /\bp_restaurant_id\b/.test(params)) {
      derived.add(name);
    }
  }

  assert.ok(derived.size >= 10, `expected at least 10 rider tenant RPCs, found ${derived.size}`);
  const tenantDbSource = readFileSync(join(root, 'src', 'lib', 'tenantDb.ts'), 'utf8');
  const missingFromAllowList = [...derived].filter((name) => !TENANT_RPCS.includes(name));
  const missingFromTenantDb = [...derived].filter((name) => !tenantDbSource.includes(`'${name}'`));
  assert.deepEqual(missingFromAllowList, []);
  assert.deepEqual(missingFromTenantDb, []);
});

check('R3: tenant RPC calls pass p_restaurant_id', () => {
  if (TENANT_RPCS.length === 0) return;
  const offenders = [];
  const rpcPattern = /\.rpc\(\s*['"]([a-z_0-9]+)['"]/;
  for (const file of sourceFiles) {
    const rel = relative(root, file).split('\\').join('/');
    const lines = readFileSync(file, 'utf8').split('\n').map(stripComments);
    lines.forEach((line, index) => {
      const match = rpcPattern.exec(line);
      if (!match || !TENANT_RPCS.includes(match[1])) return;
      // A tenantDb(...).rpc(...) call is scoped by construction: tenantDb
      // injects p_restaurant_id even though the caller never writes it.
      const prefix = line.slice(0, match.index);
      if (/tenantDb\s*\(/.test(prefix)) return;
      const window = lines.slice(index, index + 10).join('\n');
      if (!/p_restaurant_id/.test(window)) {
        offenders.push(`${rel}:${index + 1} (${match[1]})`);
      }
    });
  }
  assert.deepEqual(offenders, []);
});

check('R10: delivery pricing reads the tenant rate, never the global slab config', () => {
  const pricingReaders = [
    'src/app/actions/orderActions.ts',
    'src/app/actions/distanceActions.ts',
    'src/app/checkout/page.tsx',
    'src/lib/deliveryFeeConfig.ts',
  ];
  const offenders = [];
  for (const rel of pricingReaders) {
    const text = readFileSync(join(root, rel), 'utf8');
    if (/delivery_fee_upto_|delivery_fee_after_5_/.test(text)) offenders.push(`${rel} (slab column)`);
    if (/getCachedDeliveryFeeConfig|getDeliveryFeeConfig\b/.test(text)) {
      offenders.push(`${rel} (retired global reader)`);
    }
  }
  // The rate itself must be read through the tenant gatekeeper.
  const rateReader = readFileSync(join(root, 'src/lib/deliveryFeeConfig.ts'), 'utf8');
  assert.match(rateReader, /tenantDb\(/);
  assert.match(rateReader, /delivery_rate_per_km/);
  assert.deepEqual(offenders, []);
});

check('R11: the tenant delivery-rate column is additive and restaurant-neutral', () => {
  const dir = join(root, 'supabase', 'migrations');
  const migration = readdirSync(dir)
    .filter((name) => name.endsWith('.sql'))
    .sort()
    .map((name) => readFileSync(join(dir, name), 'utf8'))
    .find((sql) => /delivery_rate_per_km/.test(sql));
  assert.ok(migration, 'no migration adds delivery_rate_per_km');
  assert.match(migration, /ADD COLUMN IF NOT EXISTS delivery_rate_per_km/);
  assert.doesNotMatch(migration, /\bDROP\b/i);
});

check('R12: operating hours and prep time are written through the tenant settings path', () => {
  const text = readFileSync(join(root, 'src/app/actions/ownerActions.ts'), 'utf8');
  for (const name of ['updateOperatingHours', 'updatePrepTime']) {
    const start = text.indexOf(`export async function ${name}`);
    assert.ok(start >= 0, `${name} not found`);
    const next = text.indexOf('export async function', start + 1);
    const body = text.slice(start, next === -1 ? undefined : next);
    assert.doesNotMatch(
      body,
      /from\(\s*['"]restaurant_settings['"]\s*\)/,
      `${name} must not write the deployment singleton directly`,
    );
  }

  const helperStart = text.indexOf('async function writeRequestTenantSettings');
  assert.ok(helperStart >= 0, 'writeRequestTenantSettings helper missing');
  const helper = text.slice(helperStart, text.indexOf('export async function updateOperatingHours'));
  assert.match(helper, /tenantDb\([\s\S]*?'restaurant_settings_v2'/);
  assert.match(helper, /kind === 'invalid'/);
  assert.match(helper, /kind === 'path'/);
});

check('R9: the tenant header name is defined exactly once', () => {
  const offenders = sourceFiles
    .map((file) => relative(root, file).split('\\').join('/'))
    .filter(
      (rel) =>
        rel !== 'src/lib/tenantSlug.ts' &&
        /x-go4bite-tenant/.test(readFileSync(join(root, rel), 'utf8'))
    );
  assert.deepEqual(offenders, []);
});

check('S4-10: legacy auth tables and ADMIN_PASSWORD are never read by SaaS code', () => {
  const offenders = runLegacyAuthGate(root);
  assert.deepEqual(offenders, [], `legacy auth access in: ${offenders.join(', ')}`);
});

check('S4-10: admin/platform tokens are minted only by the auth module with every claim', () => {
  const offenders = runTokenMintGate(root);
  assert.deepEqual(offenders, [], `token minting violations: ${offenders.join(', ')}`);
});

check('S4-10: payment secret columns are accessed only by the payment-credentials module', () => {
  const offenders = runPaymentSecretGate(root);
  assert.deepEqual(offenders, [], `payment secret access in: ${offenders.join(', ')}`);
});

check('S4-10: cross-tenant membership reads are confined to the auth allowlist', () => {
  const offenders = runMembershipReadGate(root);
  assert.deepEqual(offenders, [], `membership access in: ${offenders.join(', ')}`);
});

check('S4-10: /platform is in the single reserved-slug definition', () => {
  const offenders = runReservedSlugGate(root);
  assert.deepEqual(offenders, [], `reserved-slug violations: ${offenders.join(', ')}`);
});

if (failures.length > 0) {
  console.error(`\n${failures.length} tenant-scoping gate(s) failed`);
  process.exit(1);
}
console.log('\nAll tenant-scoping gates passed');
