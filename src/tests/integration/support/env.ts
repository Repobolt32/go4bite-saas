/**
 * Environment contract for the DB integration suite.
 *
 * `vitest.integration.config.ts` calls `assertIntegrationEnv()` at config load
 * so a missing or placeholder value fails the run loudly instead of letting
 * every suite skip itself. Never point this at a live deployment.
 */

const PLACEHOLDER_RE =
  /your-project|your-db-password|test\.supabase\.co|placeholder|test-secret-key|test-publishable-key|test-jwt-secret|ci-build-placeholder/i;

type Env = Record<string, string | undefined>;

function firstNonEmpty(env: Env, names: string[]): { name: string; value: string } | null {
  for (const name of names) {
    const value = env[name]?.trim();
    if (value) return { name, value };
  }
  return null;
}

export interface IntegrationEnv {
  supabaseUrl: string;
  serviceKey: string;
  anonKey: string;
  dbUrl: string;
  jwtSecret: string;
  restoId: string;
}

const REQUIRED: Array<{ key: keyof IntegrationEnv; names: string[] }> = [
  { key: 'supabaseUrl', names: ['NEXT_PUBLIC_SUPABASE_URL'] },
  { key: 'serviceKey', names: ['SUPABASE_SECRET_KEY', 'SUPABASE_SERVICE_ROLE_KEY'] },
  { key: 'anonKey', names: ['NEXT_PUBLIC_SUPABASE_ANON_KEY', 'NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY'] },
  { key: 'dbUrl', names: ['SUPABASE_DB_URL'] },
  { key: 'jwtSecret', names: ['JWT_SECRET'] },
  { key: 'restoId', names: ['NEXT_PUBLIC_RESTO_ID'] },
];

/**
 * Throws if any required integration env var is missing or still a placeholder.
 * Returns the resolved values otherwise.
 */
export function assertIntegrationEnv(env: Env = process.env): IntegrationEnv {
  const missing: string[] = [];
  const placeholder: string[] = [];
  const resolved: Partial<IntegrationEnv> = {};

  for (const { key, names } of REQUIRED) {
    const hit = firstNonEmpty(env, names);
    if (!hit) {
      missing.push(names.join(' / '));
      continue;
    }
    if (PLACEHOLDER_RE.test(hit.value)) {
      placeholder.push(`${hit.name} (looks like a placeholder)`);
      continue;
    }
    resolved[key] = hit.value;
  }

  if (missing.length || placeholder.length) {
    const parts: string[] = [];
    if (missing.length) parts.push(`missing: ${missing.join(', ')}`);
    if (placeholder.length) parts.push(`placeholder: ${placeholder.join(', ')}`);
    throw new Error(
      `[integration] Refusing to run with incomplete Supabase env (${parts.join('; ')}). ` +
        'Set real throwaway-Supabase values in .env (or CI env). Skips are not a pass.',
    );
  }

  return resolved as IntegrationEnv;
}

/** Lazy accessor used by integration tests (throws with the same contract). */
export const integrationEnv: IntegrationEnv = {
  get supabaseUrl() {
    return assertIntegrationEnv().supabaseUrl;
  },
  get serviceKey() {
    return assertIntegrationEnv().serviceKey;
  },
  get anonKey() {
    return assertIntegrationEnv().anonKey;
  },
  get dbUrl() {
    return assertIntegrationEnv().dbUrl;
  },
  get jwtSecret() {
    return assertIntegrationEnv().jwtSecret;
  },
  get restoId() {
    return assertIntegrationEnv().restoId;
  },
};
