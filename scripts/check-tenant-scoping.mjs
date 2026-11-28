import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const root = process.cwd();

const TENANT_TABLES = [
  'addon_groups',
  'addon_items',
  'attributes',
  'batches',
  'categories',
  'customers',
  'delivery_assignments',
  'dish_ratings',
  'items',
  'menu_items',
  'offers',
  'order_items',
  'order_pickup_otps',
  'order_return_otps',
  'order_returns',
  'orders',
  'payments',
  'restaurant_settings_v2',
  'rider_offer_rejections',
  'taxes',
  'variations',
];

// Tenant RPCs must accept p_restaurant_id.
const TENANT_RPCS = ['create_order_with_items'];

// Pre-approved debt, each with its conversion phase. Converted in P2+; remove
// an entry in the same change that converts the file. Never add one without a
// phase label pointing at the REPORT §9 build order.
const DEBT_ALLOWLIST = new Map([
  ['src/app/actions/menuActions.ts', 'P6 (delete unused action)'],
  ['src/app/actions/onboardingActions.ts', 'P4 (accounts/provisioning)'],
  ['src/app/actions/ownerActions.ts', 'P3 (owner/rider order lifecycle)'],
  ['src/app/actions/printActions.ts', 'P5 (reports/print scoping)'],
  ['src/app/actions/reportActions.ts', 'P5 (reports scoping)'],
  ['src/app/actions/returnOtpActions.ts', 'P3 (rider handback flow)'],
  ['src/app/actions/riderActions.server.ts', 'P3 (rider memberships)'],
  ['src/app/actions/settlementActions.ts', 'P3 (rider settlements)'],
  ['src/app/actions/usageActions.ts', 'P5 (plan usage scoping)'],
  ['src/app/api/cron/complete-stuck-orders/route.ts', 'P5 (cron fan-out)'],
  ['src/app/api/cron/reconcile-payments/route.ts', 'P5 (cron fan-out)'],
  ['src/app/api/cron/recover-refunds/route.ts', 'P5 (cron fan-out)'],
  ['src/app/api/webhook/razorpay/route.ts', 'P4 (webhook path cutover)'],
  ['src/lib/orderRoute.ts', 'P3 (rider dispatch)'],
  ['src/lib/refundRecovery.ts', 'P5 (cron fan-out)'],
  ['src/lib/riderLocationWrite.ts', 'P3 (rider memberships)'],
  ['src/lib/riderPush.ts', 'P3 (rider memberships)'],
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

function readLines(file) {
  return readFileSync(file, 'utf8').split('\n').map(stripComments);
}

function lineNumberAt(text, index) {
  let line = 1;
  for (let i = 0; i < index; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}

// Matches across line breaks so a multi-line
// `supabaseAdmin\n  .from('orders')` chain is still a tenant-table access.
function findTableRefs(lines) {
  const text = lines.join('\n');
  const refs = [];
  const pattern = /supabaseAdmin\s*\.\s*from\(\s*['"]([a-z_0-9]+)['"]\s*\)/g;
  for (const match of text.matchAll(pattern)) {
    refs.push({ table: match[1], line: lineNumberAt(text, match.index), index: match.index });
  }
  return { text, refs };
}

function findRpcRefs(lines) {
  const text = lines.join('\n');
  const refs = [];
  const pattern = /\.rpc\(\s*['"]([a-z_0-9]+)['"]/g;
  for (const match of text.matchAll(pattern)) {
    refs.push({ name: match[1], line: lineNumberAt(text, match.index), index: match.index });
  }
  return refs;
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

const scopedPattern =
  /\.eq\(\s*['"]restaurant_id['"]|\.in\(\s*['"]restaurant_id['"]|\.match\(\s*\{\s*restaurant_id/;

check('R1: tenant-table reads/writes are filtered by restaurant_id', () => {
  const offenders = [];
  for (const file of sourceFiles) {
    const rel = relative(root, file).split('\\').join('/');
    if (DEBT_ALLOWLIST.has(rel)) continue;
    const lines = readLines(file);
    const { text, refs } = findTableRefs(lines);
    for (const ref of refs) {
      if (!TENANT_TABLES.includes(ref.table)) continue;
      const lineIndex = ref.line - 1;
      const window = lines.slice(lineIndex, lineIndex + 10).join('\n');
      if (!scopedPattern.test(window)) {
        offenders.push(`${rel}:${ref.line} (${ref.table})`);
      }
      void text;
    }
  }
  assert.deepEqual(offenders, []);
});

check('R2: tenant-table inserts inject restaurant_id', () => {
  const offenders = [];
  for (const file of sourceFiles) {
    const rel = relative(root, file).split('\\').join('/');
    if (DEBT_ALLOWLIST.has(rel)) continue;
    const lines = readLines(file);
    const { refs } = findTableRefs(lines);
    for (const ref of refs) {
      if (!TENANT_TABLES.includes(ref.table)) continue;
      const lineIndex = ref.line - 1;
      const window = lines.slice(lineIndex, lineIndex + 12).join('\n');
      const isWrite = /\.(insert|upsert)\s*\(/.test(window);
      if (isWrite && !/restaurant_id/.test(window)) {
        offenders.push(`${rel}:${ref.line} (${ref.table})`);
      }
    }
  }
  assert.deepEqual(offenders, []);
});

check('R3: tenant RPC calls pass p_restaurant_id', () => {
  if (TENANT_RPCS.length === 0) return;
  const offenders = [];
  for (const file of sourceFiles) {
    const rel = relative(root, file).split('\\').join('/');
    if (DEBT_ALLOWLIST.has(rel)) continue;
    const lines = readLines(file);
    for (const ref of findRpcRefs(lines)) {
      if (!TENANT_RPCS.includes(ref.name)) continue;
      const lineIndex = ref.line - 1;
      const window = lines.slice(Math.max(0, lineIndex - 3), lineIndex + 10).join('\n');
      // tenantDb.rpc injects p_restaurant_id (covered by its unit test).
      if (!/p_restaurant_id/.test(window) && !/tenantDb\s*\(/.test(window)) {
        offenders.push(`${rel}:${ref.line} (${ref.name})`);
      }
    }
  }
  assert.deepEqual(offenders, []);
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

if (failures.length > 0) {
  console.error(`\n${failures.length} tenant-scoping gate(s) failed`);
  process.exit(1);
}
console.log('\nAll tenant-scoping gates passed');
