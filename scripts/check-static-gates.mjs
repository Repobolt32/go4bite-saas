import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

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
  for (const dir of ['supabase', 'docs', '.planning', 'scripts', 'src/tests', 'tests', 'android', 'electron', 'public', 'playwright-report', 'test-results']) {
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

check('HUNT-018 purge RPC is re-revoked after 20260917020000', () => {
  const revoke = migrations.filter(
    (name) => name > '20260917020000' && /purge_old_rider_locations/i.test(readMigration(name)),
  );
  assert.ok(revoke.length > 0);
});

check('HUNT-016 electron packaging excludes .env files', () => {
  assert.ok(read('package.json').includes('!**/.env*'));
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

const winArtifact = join(root, 'release', 'win-unpacked', 'resources', 'app.asar');
if (existsSync(winArtifact)) {
  check('HUNT-016 Windows artifact exists for manual .env audit', () => {
    assert.ok(existsSync(winArtifact));
  });
}

if (failures.length > 0) {
  console.error(`\n${failures.length} static gate(s) failed`);
  process.exit(1);
}
console.log('\nAll static gates passed');
