/**
 * Single environment contract for the live DB integration and Playwright E2E
 * suites. Used by:
 *   - `node scripts/check-test-env.mjs <integration|e2e>` in CI preflight
 *   - `vitest.integration.config.ts` and `playwright.config.ts` at load time
 *
 * Never prints values — only variable names and the rule that failed.
 */

const PLACEHOLDER_RE =
  /your-project|your-db-password|test\.supabase\.co|placeholder|test-secret-key|test-publishable-key|test-jwt-secret|ci-build-placeholder/i;

const RAZORPAY_TEST_PREFIX = 'rzp_test_';

/** @typedef {{ label: string; names: string[]; razorpayTestKey?: boolean }} Rule */

/** @type {Record<'integration' | 'e2e', Rule[]>} */
const RULES = {
  integration: [
    { label: 'NEXT_PUBLIC_SUPABASE_URL', names: ['NEXT_PUBLIC_SUPABASE_URL'] },
    {
      label: 'NEXT_PUBLIC_SUPABASE_ANON_KEY or NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY',
      names: ['NEXT_PUBLIC_SUPABASE_ANON_KEY', 'NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY'],
    },
    {
      label: 'SUPABASE_SECRET_KEY or SUPABASE_SERVICE_ROLE_KEY',
      names: ['SUPABASE_SECRET_KEY', 'SUPABASE_SERVICE_ROLE_KEY'],
    },
    { label: 'SUPABASE_DB_URL', names: ['SUPABASE_DB_URL'] },
    { label: 'JWT_SECRET', names: ['JWT_SECRET'] },
    { label: 'NEXT_PUBLIC_RESTO_ID', names: ['NEXT_PUBLIC_RESTO_ID'] },
    { label: 'GOOGLE_MAPS_API_KEY', names: ['GOOGLE_MAPS_API_KEY'] },
    { label: 'RAZORPAY_KEY_ID', names: ['RAZORPAY_KEY_ID'], razorpayTestKey: true },
    { label: 'RAZORPAY_KEY_SECRET', names: ['RAZORPAY_KEY_SECRET'] },
    { label: 'RAZORPAY_WEBHOOK_SECRET', names: ['RAZORPAY_WEBHOOK_SECRET'] },
    {
      label: 'NEXT_PUBLIC_RAZORPAY_KEY_ID',
      names: ['NEXT_PUBLIC_RAZORPAY_KEY_ID'],
      razorpayTestKey: true,
    },
  ],
  e2e: [
    { label: 'NEXT_PUBLIC_SUPABASE_URL', names: ['NEXT_PUBLIC_SUPABASE_URL'] },
    {
      label: 'NEXT_PUBLIC_SUPABASE_ANON_KEY or NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY',
      names: ['NEXT_PUBLIC_SUPABASE_ANON_KEY', 'NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY'],
    },
    {
      label: 'SUPABASE_SECRET_KEY or SUPABASE_SERVICE_ROLE_KEY',
      names: ['SUPABASE_SECRET_KEY', 'SUPABASE_SERVICE_ROLE_KEY'],
    },
    { label: 'SUPABASE_DB_URL', names: ['SUPABASE_DB_URL'] },
    { label: 'JWT_SECRET', names: ['JWT_SECRET'] },
    { label: 'ADMIN_PASSWORD', names: ['ADMIN_PASSWORD'] },
    { label: 'E2E_VERIFICATION_SECRET', names: ['E2E_VERIFICATION_SECRET'] },
    { label: 'NEXT_PUBLIC_RESTO_ID', names: ['NEXT_PUBLIC_RESTO_ID'] },
    { label: 'NEXT_PUBLIC_RESTO_PHONE', names: ['NEXT_PUBLIC_RESTO_PHONE'] },
    { label: 'NEXT_PUBLIC_RESTO_LAT', names: ['NEXT_PUBLIC_RESTO_LAT'] },
    { label: 'NEXT_PUBLIC_RESTO_LNG', names: ['NEXT_PUBLIC_RESTO_LNG'] },
    { label: 'GOOGLE_MAPS_API_KEY', names: ['GOOGLE_MAPS_API_KEY'] },
    { label: 'NEXT_PUBLIC_GOOGLE_MAPS_API_KEY', names: ['NEXT_PUBLIC_GOOGLE_MAPS_API_KEY'] },
    { label: 'RAZORPAY_KEY_ID', names: ['RAZORPAY_KEY_ID'], razorpayTestKey: true },
    { label: 'RAZORPAY_KEY_SECRET', names: ['RAZORPAY_KEY_SECRET'] },
    { label: 'RAZORPAY_WEBHOOK_SECRET', names: ['RAZORPAY_WEBHOOK_SECRET'] },
    {
      label: 'NEXT_PUBLIC_RAZORPAY_KEY_ID',
      names: ['NEXT_PUBLIC_RAZORPAY_KEY_ID'],
      razorpayTestKey: true,
    },
    { label: 'NEXT_PUBLIC_ENABLE_COD', names: ['NEXT_PUBLIC_ENABLE_COD'] },
  ],
};

/**
 * @param {'integration' | 'e2e'} kind
 * @param {Record<string, string | undefined>} env
 * @returns {string[]} human-readable problems; empty means valid.
 */
export function findTestEnvProblems(kind, env = process.env) {
  /** @type {string[]} */
  const problems = [];
  const rules = RULES[kind];
  if (!rules) throw new Error(`[test-env] unknown suite kind: ${kind}`);

  for (const rule of rules) {
    let hit = null;
    for (const name of rule.names) {
      const value = env[name]?.trim();
      if (value) {
        hit = { name, value };
        break;
      }
    }
    if (!hit) {
      problems.push(`Missing required value: ${rule.label}`);
      continue;
    }
    if (PLACEHOLDER_RE.test(hit.value)) {
      problems.push(`Placeholder value (not allowed): ${hit.name}`);
    }
    if (rule.razorpayTestKey && !hit.value.startsWith(RAZORPAY_TEST_PREFIX)) {
      problems.push(`${hit.name} must be a Razorpay test-mode key (starts with ${RAZORPAY_TEST_PREFIX})`);
    }
  }
  return problems;
}

/**
 * @param {'integration' | 'e2e'} kind
 * @param {Record<string, string | undefined>} env
 */
export function assertTestEnv(kind, env = process.env) {
  const problems = findTestEnvProblems(kind, env);
  if (problems.length > 0) {
    throw new Error(
      `[test-env] Refusing to run ${kind} tests with an incomplete or unsafe environment:\n` +
        problems.map((p) => `  - ${p}`).join('\n') +
        '\nSet the real throwaway-Supabase/test-mode values in .env or CI env. Skips are not a pass.',
    );
  }
}
