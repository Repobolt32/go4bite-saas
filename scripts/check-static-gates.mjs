import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { verifyCapacitorConfig } from './check-capacitor-config.mjs';
import {
  runPhoneOnlyRecoveryGate,
  runWhatsAppOnlyRecoveryGate,
} from './lib/recovery-gates.mjs';

function isSensitiveKeyFile(fileName) {
  const base = String(fileName).toLowerCase();
  return /\.(keystore|p12|jks|pfx)$/.test(base) || /keystore.*password/.test(base);
}

const root = process.cwd();
const read = (p) => readFileSync(join(root, p), 'utf8');
const migrationsDir = join(root, 'supabase', 'migrations');
const migrations = readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort();
const readMigration = (name) => readFileSync(join(migrationsDir, name), 'utf8');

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

check('outputFileTracingExcludes covers non-runtime trees', () => {
  const config = read('next.config.ts');
  assert.match(config, /outputFileTracingExcludes\s*:\s*\{/);
  assert.match(config, /'\*'\s*:\s*\[/);
  for (const dir of ['supabase', 'docs', 'scripts', 'src/tests', 'tests', 'android', 'electron', 'public', 'playwright-report', 'test-results']) {
    assert.ok(config.includes(`'${dir}/**'`), `missing '${dir}/**'`);
  }
});

check('admin/owner/rider surfaces use toasts, not alert()', () => {
  const surfaces = [
    join(root, 'src', 'components', 'admin'),
    join(root, 'src', 'components', 'owner'),
    join(root, 'src', 'components', 'rider'),
    join(root, 'src', 'app', 'admin'),
    join(root, 'src', 'app', 'rider'),
  ];
  const offenders = [];
  for (const dir of surfaces) {
    for (const file of walk(dir)) {
      if (!/\.(tsx|ts)$/.test(file) || file.includes('.test.')) continue;
      readFileSync(file, 'utf8')
        .split('\n')
        .forEach((line, index) => {
          if (/\balert\(/.test(stripComments(line))) {
            offenders.push(`${relative(root, file)}:${index + 1}`);
          }
        });
    }
  }
  assert.deepEqual(offenders, []);
});

check('toast infrastructure is wired into the root layout', () => {
  const provider = read('src/components/ui/ToastProvider.tsx');
  assert.ok(provider.includes('export function ToastProvider'));
  assert.ok(provider.includes('export function useToast'));
  assert.ok(read('src/app/layout.tsx').includes('<ToastProvider>'));
});

check('no phone-only order recovery action remains under src/', () => {
  const offenders = runPhoneOnlyRecoveryGate(root);
  assert.deepEqual(offenders, [], `phone-only recovery action found in: ${offenders.join(', ')}`);
});

check('recovery path and docs stay WhatsApp-only (no SMS/MSG91/DLT)', () => {
  const offenders = runWhatsAppOnlyRecoveryGate(root);
  assert.deepEqual(offenders, [], `SMS/MSG91/DLT found in recovery files: ${offenders.join(', ')}`);
});

check('HUNT-018 purge RPC is re-revoked after 20260917020000', () => {
  const revoke = migrations.filter(
    (name) => name > '20260917020000' && /purge_old_rider_locations/i.test(readMigration(name)),
  );
  assert.ok(revoke.length > 0);
});

check('HUNT-016 electron packaging excludes .env files', () => {
  assert.ok(read('package.json').includes('!**/.env*'));
});

check('signing keystores and plaintext passwords are not in the working tree', () => {
  const skipDirs = new Set([
    'node_modules', '.git', '.next', 'release', 'coverage', 'test-results',
    'playwright-report', 'artifacts', 'out',
  ]);
  const offenders = [];
  const scan = (dir) => {
    for (const entry of readdirSync(dir)) {
      if (skipDirs.has(entry) || entry.startsWith('.next-')) continue;
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) {
        const relDir = relative(root, full).replace(/\\/g, '/');
        if (relDir === 'android/.gradle' || relDir === 'android/app/build') continue;
        scan(full);
      } else if (isSensitiveKeyFile(entry)) {
        offenders.push(relative(root, full));
      }
    }
  };
  scan(root);
  assert.deepEqual(offenders, [], `Sensitive signing files found: ${offenders.join(', ')}`);
});

check('HUNT-001 cancel path nulls delivered_at', () => {
  assert.ok(read('src/app/actions/orderActions.ts').includes('delivered_at: null'));
});

check('HUNT-001 delivered_at guard migration exists', () => {
  assert.ok(migrations.some((name) => /delivered_at/i.test(readMigration(name))));
});

check('HUNT-007 offline batch assignment is rejected at the DB layer', () => {
  assert.ok(
    migrations.some(
      (name) => name >= '20260919000000' && /is_online/i.test(readMigration(name)),
    ),
  );
});

check('HUNT-004 create_order_with_items recomputes totals', () => {
  assert.ok(
    migrations.some(
      (name) =>
        /create_order_with_items/i.test(readMigration(name)) &&
        /v_expected|line_sum/i.test(readMigration(name)),
    ),
  );
});

check('HUNT-021 earliest migration creates the status column it alters', () => {
  const sql = readMigration('20260417205730_rider_phone_routing.sql');
  const createBlock = /CREATE TABLE[\s\S]*?\([\s\S]*?\);/i.exec(sql)?.[0] ?? '';
  assert.match(createBlock, /status/i);
});

function globToRegex(pattern) {
  let re = '^';
  let i = 0;
  const p = pattern.replace(/\\/g, '/');
  while (i < p.length) {
    if (p.startsWith('/**/*', i)) {
      re += '(/.*)?';
      i += 5;
    } else if (p.startsWith('/**', i)) {
      re += '(/.*)?';
      i += 3;
    } else if (p.startsWith('**', i)) {
      re += '.*';
      i += 2;
    } else if (p[i] === '*') {
      re += '[^/]*';
      i += 1;
    } else if ('./+?^$()[]{}|'.includes(p[i])) {
      re += '\\' + p[i];
      i += 1;
    } else {
      re += p[i];
      i += 1;
    }
  }
  re += '$';
  return new RegExp(re);
}

function walkElectron(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    if (entry === '.next') continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...walkElectron(full));
    else out.push(full);
  }
  return out;
}

check('all electron runtime files are packaged in build.files', () => {
  const pkg = JSON.parse(read('package.json'));
  const positivePatterns = (pkg.build?.files || []).filter((p) => !p.startsWith('!'));
  const matchers = positivePatterns.map(globToRegex);

  const electronFiles = walkElectron(join(root, 'electron')).map((f) =>
    relative(root, f).replace(/\\/g, '/'),
  );
  const runtimeFiles = electronFiles.filter(
    (f) => /\.(js|html|json)$/.test(f) || f.startsWith('electron/assets/'),
  );

  const matched = runtimeFiles.filter((f) => matchers.some((m) => m.test(f)));
  assert.ok(matched.length > 0, 'No electron runtime files matched build.files');
  assert.ok(
    matched.includes('electron/main.js'),
    'Positive control failed: electron/main.js not matched',
  );

  const missing = runtimeFiles.filter((f) => !matchers.some((m) => m.test(f)));
  assert.deepEqual(missing, [], `Unpackaged electron runtime files: ${missing.join(', ')}`);
});

const winArtifact = join(root, 'release', 'win-unpacked', 'resources', 'app.asar');
if (existsSync(winArtifact)) {
  check('HUNT-016 Windows artifact exists for manual .env audit', () => {
    assert.ok(existsSync(winArtifact));
  });
}

check('Capacitor Android config points to valid HTTPS non-localhost server.url', () => {
  verifyCapacitorConfig(join(root, 'android', 'app', 'src', 'main', 'assets', 'capacitor.config.json'), {
    allowMissing: true,
  });
});

// Migration invariant tests must exercise behaviour against a replayed schema
// (src/tests/unit/migrations/support/embeddedPg.ts, `npm run test:db`), not
// regex the migration source text. Pre-existing files are grandfathered; new
// files must not add `readFileSync` on migrations.
const LEGACY_MIGRATION_SOURCE_TESTS = new Set([
  'autoCancelBellAnchor.test.ts',
  'autoCancelPreservesRefundState.test.ts',
  'autoCancelStaleOrders.test.ts',
  'batchDelayGate.test.ts',
  'batchRpcGuards.test.ts',
  'batchTenantMembership.test.ts',
  'bootstrapReplay.test.ts',
  'cancellationPolicy.test.ts',
  'createOrderTotalGuard.test.ts',
  'customerUnreachable.test.ts',
  'dbIntegrity.test.ts',
  'dishRatings.test.ts',
  'dropPlacedOrderStatus.test.ts',
  'fkRestrictConsistency.test.ts',
  'hardenDishRatings.test.ts',
  'huntDbIntegrity.test.ts',
  'lifecycleCancellation.test.ts',
  'lifecycleOrderReturns.test.ts',
  'lifecyclePickupOtp.test.ts',
  'lockClientPrivileges.test.ts',
  'm7RpcTenantization.test.ts',
  'migrationOrder.test.ts',
  'orderGraphTenancy.test.ts',
  'ordersPaidAt.test.ts',
  'ordersRestaurantId.test.ts',
  'ordersTrackingSecurityInvoker.test.ts',
  'paymentOfferUnique.test.ts',
  'purgeRevokeOrder.test.ts',
  'ratingThreshold.test.ts',
  'rejectOfflineBatchAssign.test.ts',
  'restaurantProfileBillingSettings.test.ts',
  'retention.test.ts',
  'revokeAnonBroadGrants.test.ts',
  'riderActiveCap.test.ts',
  'riderOfferRejections.test.ts',
  'runnerCoverage.test.ts',
  'searchPathPins.test.ts',
  'secdefPinLint.test.ts',
  'secdefTenantAudit.test.ts',
  'settleRiderWeek.test.ts',
  'simplifiedBatchRule.test.ts',
  'tenantSettlement.test.ts',
  'trackingPipeline.test.ts',
]);

check('no new source-text migration tests (use embedded-Postgres replay)', () => {
  const dir = join(root, 'src', 'tests', 'unit', 'migrations');
  const offenders = walk(dir)
    .filter((file) => /\.test\.tsx?$/.test(file))
    .filter((file) => {
      const base = file.replace(/\\/g, '/').split('/').pop();
      if (LEGACY_MIGRATION_SOURCE_TESTS.has(base)) return false;
      return readFileSync(file, 'utf8')
        .split('\n')
        .some((line) => /\breadFileSync\b/.test(stripComments(line)));
    })
    .map((file) => relative(root, file).replace(/\\/g, '/'));
  assert.deepEqual(
    offenders,
    [],
    `New migration tests must use embedded-Postgres replay instead of readFileSync: ${offenders.join(', ')}`,
  );
});

check('integration suite fails fast on missing/placeholder env', () => {
  const config = read('vitest.integration.config.ts');
  assert.match(config, /assertIntegrationEnv\s*\(/, 'vitest.integration.config.ts must call assertIntegrationEnv() at config load');
});

if (failures.length > 0) {
  console.error(`\n${failures.length} static gate(s) failed`);
  process.exit(1);
}
console.log('\nAll static gates passed');
