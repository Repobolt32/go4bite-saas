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
  'rider_join_codes',
  'rider_locations',
  'rider_memberships',
  'rider_offer_rejections',
  'rider_settlements',
  'taxes',
  'variations',
];

// Tenant RPCs must accept p_restaurant_id.
const TENANT_RPCS = [
  'create_order_with_items',
  'deliver_order',
  'disconnect_rider_membership',
  'join_batch',
  'join_batch_held_pair',
  'record_rider_location',
  'redeem_rider_join_code',
  'settle_rider_week',
];

// Pre-approved debt, each with its conversion phase. Converted in P2+; remove
// an entry in the same change that converts the file. Never add one without a
// phase label pointing at the REPORT §9 build order.
const DEBT_ALLOWLIST = new Map([
  ['src/app/actions/menuActions.ts', 'P6 (delete unused action)'],
  ['src/app/actions/onboardingActions.ts', 'P4 (accounts/provisioning)'],
  ['src/app/actions/printActions.ts', 'P5 (reports/print scoping)'],
  ['src/app/actions/reportActions.ts', 'P5 (reports scoping)'],
  ['src/app/actions/usageActions.ts', 'P5 (plan usage scoping)'],
  ['src/app/api/cron/complete-stuck-orders/route.ts', 'P5 (cron fan-out)'],
  ['src/app/api/cron/reconcile-payments/route.ts', 'P5 (cron fan-out)'],
  ['src/app/api/cron/recover-refunds/route.ts', 'P5 (cron fan-out)'],
  ['src/app/api/webhook/razorpay/route.ts', 'P4 (webhook path cutover)'],
  ['src/lib/refundRecovery.ts', 'P5 (cron fan-out)'],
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

// Strips `//` and block comments while respecting string literals, and keeps
// every newline so line numbers stay stable. A JSDoc line like
// `* const db = tenantDb(` must not register as a trusted alias, and
// `accept="image/*"` must not start a block comment.
function stripComments(text) {
  const out = [];
  let state = 'code';
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    const next = text[i + 1];
    if (state === 'code') {
      if (char === '/' && next === '/') {
        state = 'line';
        i++;
      } else if (char === '/' && next === '*') {
        state = 'block';
        i++;
      } else {
        if (char === "'" || char === '"' || char === '`') state = char;
        out.push(char);
      }
      continue;
    }
    if (state === 'line') {
      if (char === '\n') {
        out.push('\n');
        state = 'code';
      }
      continue;
    }
    if (state === 'block') {
      if (char === '*' && next === '/') {
        state = 'code';
        i++;
      } else if (char === '\n') {
        out.push('\n');
      }
      continue;
    }
    out.push(char);
    if (char === '\\') {
      if (next !== undefined) out.push(next);
      i++;
    } else if (char === state) {
      state = 'code';
    }
  }
  return out.join('');
}

function readLines(file) {
  return stripComments(readFileSync(file, 'utf8'))
    .split('\n')
    .map((line) => line.replace(/\r$/, ''));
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

const isSpace = (char) => char === ' ' || char === '\t' || char === '\n' || char === '\r';

function skipSpace(text, index) {
  let i = index;
  while (i < text.length && isSpace(text[i])) i++;
  return i;
}

function skipSpaceBack(text, index) {
  let i = index;
  while (i > 0 && isSpace(text[i - 1])) i--;
  return i;
}

// `rpc<T>(…)`: walk angle depth to the closing `>` so nested generics
// (`Record<string, Set<string>>`) and whitespace before `(` are handled.
function skipGenericArgs(text, start) {
  let depth = 0;
  const limit = Math.min(text.length, start + 500);
  for (let i = start; i < limit; i++) {
    const char = text[i];
    if (char === '<') depth++;
    else if (char === '>' && text[i - 1] !== '=') {
      depth--;
      if (depth === 0) return i + 1;
    }
  }
  return -1;
}

// End index (exclusive) of the call's argument list, paren/bracket/brace aware.
function callArgsEnd(text, openParen) {
  let depth = 0;
  let quote = null;
  const limit = Math.min(text.length, openParen + 4000);
  for (let i = openParen; i < limit; i++) {
    const char = text[i];
    if (quote !== null) {
      if (char === '\\') i++;
      else if (char === quote) quote = null;
      continue;
    }
    if (char === "'" || char === '"' || char === '`') quote = char;
    else if (char === '(' || char === '[' || char === '{') depth++;
    else if (char === ')' || char === ']' || char === '}') {
      depth--;
      if (depth === 0) return i + 1;
    }
  }
  return limit;
}

// The identifier the call is invoked on, and whether it is a property access
// (`scope.db.rpc` → property receiver `db`) or bare (`db.rpc`).
function readReceiver(text, dotIndex) {
  let end = skipSpaceBack(text, dotIndex);
  if (text[end - 1] === '?') end = skipSpaceBack(text, end - 1);
  let start = end;
  while (start > 0 && /[\w$]/.test(text[start - 1])) start--;
  const name = text.slice(start, end);
  if (!/^[A-Za-z_$][\w$]*$/.test(name)) return { receiver: null, kind: null };
  let before = start;
  while (before > 0 && (text[before - 1] === ' ' || text[before - 1] === '\t')) before--;
  const property =
    text[before - 1] === '.' || (text[before - 1] === '?' && text[before - 2] === '.');
  return { receiver: name, kind: property ? 'property' : 'bare' };
}

// `tenantDb(tenantId).rpc(...)` scopes the call directly, with no alias.
function isDirectTenantDbCall(text, dotIndex) {
  const end = skipSpaceBack(text, dotIndex);
  if (text[end - 1] !== ')') return false;
  let depth = 0;
  for (let i = end - 1; i >= 0 && end - i <= 500; i--) {
    if (text[i] === ')') depth++;
    else if (text[i] === '(') {
      depth--;
      if (depth === 0) {
        const calleeEnd = skipSpaceBack(text, i);
        let calleeStart = calleeEnd;
        while (calleeStart > 0 && /[\w$]/.test(text[calleeStart - 1])) calleeStart--;
        return text.slice(calleeStart, calleeEnd) === 'tenantDb';
      }
    }
  }
  return false;
}

function findRpcRefs(lines) {
  const text = lines.join('\n');
  const refs = [];
  let cursor = 0;
  while (cursor < text.length) {
    const dot = text.indexOf('.rpc', cursor);
    if (dot === -1) break;
    cursor = dot + 4;
    if (/[\w$]/.test(text[dot + 4] ?? '')) continue; // e.g. `.rpcHelper`
    let i = skipSpace(text, dot + 4);
    if (text[i] === '<') {
      const afterGeneric = skipGenericArgs(text, i);
      if (afterGeneric === -1) continue;
      i = skipSpace(text, afterGeneric);
    }
    if (text[i] !== '(') continue;
    i = skipSpace(text, i + 1);
    const quote = text[i];
    if (quote !== "'" && quote !== '"') continue;
    const closeQuote = text.indexOf(quote, i + 1);
    if (closeQuote === -1) continue;
    const name = text.slice(i + 1, closeQuote);
    if (!/^[a-z_0-9]+$/.test(name)) continue;
    refs.push({
      ...readReceiver(text, dot),
      name,
      line: lineNumberAt(text, dot),
      index: dot,
      args: text.slice(i, callArgsEnd(text, i)),
      directTenantDbCall: isDirectTenantDbCall(text, dot),
    });
  }
  return refs;
}

function tenantTrust(text) {
  const bare = new Set(
    [...text.matchAll(/const\s+([A-Za-z_$][\w$]*)\s*=\s*tenantDb\s*\(/g)].map((m) => m[1])
  );
  const property = new Set(
    [...text.matchAll(/([A-Za-z_$][\w$]*)\s*:\s*tenantDb\s*\(/g)].map((m) => m[1])
  );
  // A name assigned the raw client anywhere is never trusted, even if another
  // scope binds the same name to tenantDb.
  const supabaseAdmin = new Set([
    ...[...text.matchAll(/const\s+([A-Za-z_$][\w$]*)\s*=\s*supabaseAdmin\b/g)].map(
      (m) => m[1]
    ),
    ...[...text.matchAll(/([A-Za-z_$][\w$]*)\s*:\s*supabaseAdmin\b/g)].map((m) => m[1]),
  ]);
  return { bare, property, supabaseAdmin };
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
    const trust = tenantTrust(lines.join('\n'));
    for (const ref of findRpcRefs(lines)) {
      if (!TENANT_RPCS.includes(ref.name)) continue;
      // tenantDb(tenantId) injects p_restaurant_id (covered by its unit test).
      if (ref.directTenantDbCall) continue;
      if (ref.receiver !== null && !trust.supabaseAdmin.has(ref.receiver)) {
        // A bare alias is trusted only via `const db = tenantDb(`; a property
        // receiver only via a bound `db: tenantDb(` in this file.
        const trusted =
          ref.kind === 'bare' ? trust.bare.has(ref.receiver) : trust.property.has(ref.receiver);
        if (trusted) continue;
      }
      if (/p_restaurant_id/.test(ref.args)) continue;
      offenders.push(`${rel}:${ref.line} (${ref.name})`);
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
