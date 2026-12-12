import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * S3-06 rollout contract: the deployment apply list, generated types, and the
 * operator docs must stay in step. These assertions are static because the
 * acceptance criteria are registration + documentation, not runtime behavior.
 */

const ROOT = process.cwd();
const MIGRATIONS_DIR = join(ROOT, 'supabase/migrations');
const RUNNER = join(ROOT, 'scripts/apply_migrations.mjs');
const TYPES = join(ROOT, 'src/types/database.types.ts');
const ENV_EXAMPLE = join(ROOT, '.env.example');
const WHATSAPP_SETUP = join(ROOT, 'docs/WHATSAPP-SETUP.md');
const DEPLOYMENT = join(ROOT, 'docs/DEPLOYMENT.md');

const RECOVERY_MIGRATION = '20261213000001_tenant_recovery_otps.sql';
const PRECEDING_MIGRATION = '20261213000000_customer_unreachable.sql';

const RECOVERY_RPCS = [
  'consume_recovery_otp',
  'get_pending_recovery_otp',
  'issue_recovery_otp',
  'record_recovery_otp_failure',
] as const;

/** Every recovery variable, with its documented default (`null` = required, no default). */
const RECOVERY_VARIABLES: ReadonlyArray<readonly [string, string | null]> = [
  ['RECOVERY_OTP_ENABLED', 'false'],
  ['RECOVERY_OTP_SECRET', null],
  ['RECOVERY_OTP_TTL_SECONDS', '300'],
  ['RECOVERY_OTP_MAX_ATTEMPTS', '3'],
  ['RECOVERY_OTP_RESEND_COOLDOWN_SECONDS', '60'],
  ['RECOVERY_SESSION_TTL_SECONDS', '1800'],
  ['RECOVERY_PHONE_COUNTRY_CODE', '91'],
  ['RECOVERY_LOOKBACK_ORDERS', '20'],
  ['RECOVERY_LOOKBACK_DAYS', '30'],
  ['WHATSAPP_OTP_TEMPLATE_NAME', null],
  ['WHATSAPP_OTP_TEMPLATE_LANG', 'en'],
];

const read = (path: string): string => readFileSync(path, 'utf8');

function runnerFiles(): string[] {
  const match = read(RUNNER).match(/const\s+files\s*=\s*\[([\s\S]*?)\]/);
  if (!match) throw new Error('files array not found in apply_migrations.mjs');
  return [...match[1].matchAll(/'([^']+\.sql)'/g)].map((m) =>
    m[1].replace(/^supabase\/migrations\//, ''),
  );
}

function envExampleKeys(): Set<string> {
  const keys = new Set<string>();
  for (const line of read(ENV_EXAMPLE).split('\n')) {
    const match = line.match(/^((?:RECOVERY|WHATSAPP_OTP)_[A-Z0-9_]+)=/);
    if (match) keys.add(match[1]);
  }
  return keys;
}

/** Parse the recovery variable table in WHATSAPP-SETUP.md. */
function documentedRecoveryVars(): Map<string, string> {
  const rows = new Map<string, string>();
  const tableRow = /^\|\s*`((?:RECOVERY|WHATSAPP_OTP)_[A-Z0-9_]+)`\s*\|\s*([^|]*?)\s*\|/gm;
  for (const match of read(WHATSAPP_SETUP).matchAll(tableRow)) {
    rows.set(match[1], match[2].replace(/`/g, '').trim());
  }
  return rows;
}

describe('S3-06 recovery migration registration', () => {
  it('registers the recovery migration in the deployment apply list', () => {
    expect(runnerFiles()).toContain(RECOVERY_MIGRATION);
    expect(existsSync(join(MIGRATIONS_DIR, RECOVERY_MIGRATION))).toBe(true);
  });

  it('applies the recovery migration after master migrations without a version collision', () => {
    const files = runnerFiles();
    expect(files).toEqual([...files].sort());
    expect(files.indexOf(RECOVERY_MIGRATION)).toBeGreaterThan(
      files.indexOf(PRECEDING_MIGRATION),
    );

    const version = RECOVERY_MIGRATION.slice(0, 14);
    const sameVersion = files.filter((file) => file.startsWith(version));
    expect(sameVersion).toEqual([RECOVERY_MIGRATION]);
  });

  it('keeps the migration additive and restaurant-neutral', () => {
    const sql = read(join(MIGRATIONS_DIR, RECOVERY_MIGRATION));
    expect(sql).not.toMatch(/\bDROP\s+(TABLE|COLUMN|TYPE|FUNCTION)\b/i);
    expect(sql).not.toMatch(/\bDELETE\s+FROM\b/i);
    expect(sql).not.toMatch(/\bTRUNCATE\b/i);
  });
});

describe('S3-06 generated database types', () => {
  it('includes the recovery_otps table with its tenant column', () => {
    const types = read(TYPES);
    expect(types).toContain('"recovery_otps":');
    const start = types.indexOf('"recovery_otps":');
    const block = types.slice(start, start + 800);
    expect(block).toContain('"restaurant_id"');
  });

  it('includes all four tenant-first recovery RPCs', () => {
    const types = read(TYPES);
    for (const rpc of RECOVERY_RPCS) {
      expect(types).toContain(`"${rpc}":`);
    }
  });
});

describe('S3-06 recovery environment variables', () => {
  it('documents every recovery variable and no others', () => {
    const expected = RECOVERY_VARIABLES.map(([name]) => name).sort();
    expect([...documentedRecoveryVars().keys()].sort()).toEqual(expected);
    expect([...envExampleKeys()].sort()).toEqual(expected);
  });

  it('documents each default (and marks the required variables as having none)', () => {
    const documented = documentedRecoveryVars();
    for (const [name, defaultValue] of RECOVERY_VARIABLES) {
      const value = documented.get(name);
      expect(value, `${name} missing from WHATSAPP-SETUP.md`).toBeDefined();
      if (defaultValue === null) {
        expect(value, `${name} should have no default`).toBe('—');
      } else {
        expect(value, `${name} default`).toBe(defaultValue);
      }
    }
  });

  it('marks recovery variables server-only and never public', () => {
    const setup = read(WHATSAPP_SETUP);
    expect(setup).toMatch(/server-only/i);
    for (const [name] of RECOVERY_VARIABLES) {
      expect(name.startsWith('NEXT_PUBLIC_')).toBe(false);
    }
  });

  it('.env.example keeps the feature off by default', () => {
    expect(read(ENV_EXAMPLE)).toMatch(/^RECOVERY_OTP_ENABLED=false$/m);
  });
});

describe('S3-06 recovery rollout documentation', () => {
  const docs = `${read(WHATSAPP_SETUP)}\n${read(DEPLOYMENT)}`;

  it('documents the Authentication template, copy-code button, and five-minute expiry', () => {
    expect(docs).toMatch(/Authentication/);
    expect(docs).toMatch(/copy[- ]code/i);
    expect(docs).toMatch(/five minutes|300 seconds/i);
    expect(docs).toMatch(/approv/i);
  });

  it('documents the dedicated secret and the reuse prohibition', () => {
    expect(docs).toMatch(/32\+? (?:characters|chars)|at least 32/i);
    expect(docs).toMatch(/deployment-unique|unique per deployment/i);
    expect(docs).toMatch(/never reuse/i);
    expect(docs).toMatch(/JWT_SECRET/);
    expect(docs).toMatch(/PICKUP_OTP_SECRET/);
  });

  it('documents per-message billing and the no-WhatsApp-number limitation', () => {
    expect(docs).toMatch(/per delivered|per-message|each delivered/i);
    expect(docs).toMatch(/no WhatsApp|without WhatsApp/i);
    expect(docs).toMatch(/fails closed/i);
    expect(docs).toMatch(/no alternate channel|no fallback channel/i);
  });

  it('documents the global limit and one-pending-code trade-off', () => {
    expect(docs).toMatch(/one live|one pending/i);
    expect(docs).toMatch(/tenant A[\s\S]*tenant B|another tenant|across (?:every|all) tenants/i);
  });

  it('documents flag-flip rollback with no database reversal', () => {
    expect(docs).toMatch(/RECOVERY_OTP_ENABLED=false/);
    expect(docs).toMatch(/no database reversal|no migration reversal/i);
    expect(docs).toMatch(/real-phone/i);
  });
});
