import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

/**
 * S4-10 static-gate rules for the accounts/auth/platform slice.
 *
 * Like the recovery gates, these are pure functions over a list of
 * `{ path, text }` entries so each rule can be exercised against a fixture
 * tree. `run*Gate(root)` is the wiring the tenant-scoping gate calls.
 *
 * Scope: the SaaS application (`src/`) and the Electron shell. Tests,
 * migrations, docs, and the legacy `redirect-app/` domain bridge are not
 * scanned — the spec records `redirect-app/` as a legacy domain bridge that
 * only tests and the clone skip-list reference.
 */

export const AUTH_MODULE = 'src/lib/auth.ts';
export const CANONICAL_RESERVED_SLUG_FILE = 'src/lib/tenantSlug.ts';

/** Legacy tables retired by S4. Nothing in the SaaS app may read or write them. */
const LEGACY_AUTH_REFERENCES = /\b(?:owner_credentials|admin_session_state)\b/;
const LEGACY_PASSWORD_ENV = /\bADMIN_PASSWORD\b/;

/**
 * Generated schema types name every column; they are types, not reads/writes.
 * Kept explicit so a real access in any other file still fails.
 */
const LEGACY_AUTH_ALLOWLIST = new Set(['src/types/database.types.ts']);

/** Columns that hold sealed payment secrets (S4-07). */
const PAYMENT_SECRET_COLUMNS = /\b(?:razorpay_key_secret|webhook_secret)\b/;

/**
 * The payment-credentials module owns every read and write of the two secret
 * columns. `paymentSettingsActions.ts` is the owner-save path that seals
 * before upsert and unseals only through `paymentSecrets.ts`.
 */
const PAYMENT_CREDENTIALS_ALLOWLIST = new Set([
  'src/lib/paymentSecrets.ts',
  'src/lib/razorpayCredentials.ts',
  'src/app/actions/paymentSettingsActions.ts',
  'src/types/database.types.ts',
]);

/**
 * Direct (cross-tenant) membership access is the auth module's one documented
 * exception: the restaurant switcher lists every membership of an account and
 * the password change bumps every membership epoch. Every other membership
 * read/write goes through `tenantDb(tenantId)`.
 */
const MEMBERSHIP_AUTH_ALLOWLIST = new Set(['src/app/actions/authActions.ts']);
const DIRECT_MEMBERSHIP_ACCESS = /\.from\(\s*['"]restaurant_members['"]\s*\)/;

/**
 * Files allowed to CONSTRUCT an admin/platform token. `auth.ts` owns the
 * session signers; `totpChallenge.ts` mints the short-lived second-factor
 * challenge (audience `go4bite:admin-totp`, never a session).
 */
const TOKEN_CONSTRUCTION_ALLOWLIST = new Set([AUTH_MODULE, 'src/lib/totpChallenge.ts']);

/**
 * Files allowed to call the session signers. These are the auth flows only;
 * minting admin/platform authority from an order, menu, or rider action fails.
 */
const TOKEN_CALL_ALLOWLIST = new Set([
  AUTH_MODULE,
  'src/app/actions/authActions.ts',
  'src/app/actions/totpActions.ts',
  'src/app/actions/platformActions.ts',
]);

const ADMIN_PLATFORM_AUDIENCE =
  /role\s*:\s*['"](?:admin|platform)['"]|ROLE_AUDIENCE\s*\.\s*(?:admin|platform)\b|['"]go4bite:(?:admin|platform)['"]/;
const SESSION_SIGNER_CALL = /\b(?:signAdminSession|signPlatformSession)\s*\(/;

const ADMIN_CLAIM_KEYS = ['sub', 'restaurant_id', 'tv', 'atv'];

const RESERVED_SLUG_DEFINITION = /\b(?:export\s+)?const\s+RESERVED_SLUGS\b/;

/** Route words that only a reserved-slug list would cluster together. */
const CORE_RESERVED_WORDS = ['admin', 'checkout', 'rider', 'api', 'platform', 'setup', 'track'];

const SCAN_ROOTS = ['src', 'electron'];
const TEXT_FILE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
const SKIP_DIRS = new Set(['tests', 'node_modules', '.next', 'dist', 'build', 'coverage']);

function walk(dir, root) {
  const out = [];
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir)) {
    if (SKIP_DIRS.has(entry) || entry.startsWith('.next')) continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...walk(full, root));
    else if (TEXT_FILE.test(entry) && !/\.(?:test|spec)\.[^/]+$/.test(entry)) {
      out.push({
        path: relative(root, full).split('\\').join('/'),
        text: readFileSync(full, 'utf8'),
      });
    }
  }
  return out;
}

/** Every SaaS/Electron source entry, tests excluded. */
export function collectApplicationSources(root) {
  const entries = [];
  for (const dir of SCAN_ROOTS) entries.push(...walk(join(root, dir), root));
  return entries;
}

function firstLine(path, text, pattern) {
  const lines = text.split('\n');
  const index = lines.findIndex((line) => pattern.test(line));
  return index === -1 ? path : `${path}:${index + 1}`;
}

/** Extract a balanced `{...}` body starting at the first `{` after `name`. */
function extractFunctionBody(text, name) {
  const decl = new RegExp(`function\\s+${name}\\b`).exec(text);
  if (!decl) return null;
  const start = text.indexOf('{', decl.index);
  if (start === -1) return null;
  let depth = 0;
  let quote = null;
  for (let i = start; i < text.length; i += 1) {
    const char = text[i];
    if (quote) {
      if (char === '\\') i += 1;
      else if (char === quote) quote = null;
      continue;
    }
    if (char === "'" || char === '"' || char === '`') quote = char;
    else if (char === '{') depth += 1;
    else if (char === '}') {
      depth -= 1;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return null;
}

/**
 * Legacy global auth must never be read or written by SaaS code. The retired
 * `owner_credentials`/`admin_session_state` tables and the `ADMIN_PASSWORD`
 * environment variable may only appear in migrations, tests, docs, and the
 * generated schema types.
 */
export function findLegacyAuthViolations(entries) {
  const offenders = [];
  for (const entry of entries) {
    if (LEGACY_AUTH_ALLOWLIST.has(entry.path)) continue;
    if (!LEGACY_AUTH_REFERENCES.test(entry.text) && !LEGACY_PASSWORD_ENV.test(entry.text)) {
      continue;
    }
    const lines = entry.text.split('\n');
    const index = lines.findIndex(
      (line) => LEGACY_AUTH_REFERENCES.test(line) || LEGACY_PASSWORD_ENV.test(line),
    );
    offenders.push(`${entry.path}:${index + 1}`);
  }
  return offenders;
}

/**
 * Admin/platform JWTs are minted only by the auth module. A hand-rolled
 * `new SignJWT` with an admin/platform role or audience, or a call to a
 * session signer outside the auth flows, fails.
 */
export function findTokenMintViolations(entries) {
  const offenders = [];
  for (const entry of entries) {
    const lines = entry.text.split('\n');
    lines.forEach((line, index) => {
      if (
        !TOKEN_CONSTRUCTION_ALLOWLIST.has(entry.path) &&
        /\bnew\s+SignJWT\s*\(/.test(line)
      ) {
        const window = lines.slice(index, index + 15).join('\n');
        if (ADMIN_PLATFORM_AUDIENCE.test(window)) {
          offenders.push(
            `${entry.path}:${index + 1} (admin/platform JWT minted outside ${AUTH_MODULE})`,
          );
        }
      }
      if (!TOKEN_CALL_ALLOWLIST.has(entry.path) && SESSION_SIGNER_CALL.test(line)) {
        offenders.push(
          `${entry.path}:${index + 1} (admin/platform session minted outside the auth flows)`,
        );
      }
    });
  }
  return offenders;
}

/**
 * The admin session must carry the account id (`sub`), the restaurant id
 * (`restaurant_id`), the membership epoch (`tv`), and the account epoch
 * (`atv`). Dropping any one silently widens the session.
 */
export function findAdminClaimGaps(entries) {
  const auth = entries.find((entry) => entry.path === AUTH_MODULE);
  if (!auth) return [];
  const body = extractFunctionBody(auth.text, 'signAdminSession');
  if (!body) return [`${AUTH_MODULE} (signAdminSession is missing)`];
  return ADMIN_CLAIM_KEYS.filter(
    (key) => !new RegExp(`\\b${key}\\s*:`).test(body),
  ).map((key) => `${AUTH_MODULE} (signAdminSession is missing the ${key} claim)`);
}

/** Payment secret columns are selected/written only by the credentials module. */
export function findPaymentSecretViolations(entries) {
  return entries
    .filter(
      (entry) =>
        !PAYMENT_CREDENTIALS_ALLOWLIST.has(entry.path) &&
        PAYMENT_SECRET_COLUMNS.test(entry.text),
    )
    .map((entry) => firstLine(entry.path, entry.text, PAYMENT_SECRET_COLUMNS));
}

/** Cross-tenant membership reads live only in the auth module's allowlist. */
export function findMembershipReadViolations(entries) {
  return entries
    .filter(
      (entry) =>
        !MEMBERSHIP_AUTH_ALLOWLIST.has(entry.path) &&
        DIRECT_MEMBERSHIP_ACCESS.test(entry.text),
    )
    .map((entry) => firstLine(entry.path, entry.text, DIRECT_MEMBERSHIP_ACCESS));
}

function reservedSlugBlock(text) {
  const start = text.indexOf('RESERVED_SLUGS');
  if (start === -1) return '';
  const end = text.indexOf(']);', start);
  return end === -1 ? text.slice(start, start + 2000) : text.slice(start, end + 3);
}

/**
 * `/platform` lives in the single canonical reserved-slug definition, and no
 * second hardcoded reserved-slug list appears in the SaaS app.
 */
export function findReservedSlugViolations(entries) {
  const offenders = [];
  const definitions = entries.filter((entry) => RESERVED_SLUG_DEFINITION.test(entry.text));
  const canonical = entries.find((entry) => entry.path === CANONICAL_RESERVED_SLUG_FILE);

  if (!canonical) {
    offenders.push(`${CANONICAL_RESERVED_SLUG_FILE} (reserved-slug definition is missing)`);
  } else {
    const block = reservedSlugBlock(canonical.text);
    if (!/['"]platform['"]/.test(block)) {
      offenders.push(
        `${CANONICAL_RESERVED_SLUG_FILE} (RESERVED_SLUGS does not list 'platform')`,
      );
    }
  }

  for (const definition of definitions) {
    if (definition.path !== CANONICAL_RESERVED_SLUG_FILE) {
      offenders.push(`${definition.path} (second RESERVED_SLUGS definition)`);
    }
  }

  for (const entry of entries) {
    if (entry.path === CANONICAL_RESERVED_SLUG_FILE) continue;
    const lines = entry.text.split('\n');
    lines.forEach((line, index) => {
      if (!/new\s+Set\s*\(\s*\[|=\s*\[/.test(line)) return;
      const window = lines.slice(index, index + 20).join('\n');
      const hits = CORE_RESERVED_WORDS.filter((word) =>
        new RegExp(`['"]${word}['"]`).test(window),
      );
      if (hits.length >= 2) {
        offenders.push(
          `${entry.path}:${index + 1} (second hardcoded reserved-slug list)`,
        );
      }
    });
  }

  return offenders;
}

export function runLegacyAuthGate(root) {
  return findLegacyAuthViolations(collectApplicationSources(root));
}

export function runTokenMintGate(root) {
  const entries = collectApplicationSources(root);
  return [...findTokenMintViolations(entries), ...findAdminClaimGaps(entries)];
}

export function runPaymentSecretGate(root) {
  return findPaymentSecretViolations(collectApplicationSources(root));
}

export function runMembershipReadGate(root) {
  return findMembershipReadViolations(collectApplicationSources(root));
}

export function runReservedSlugGate(root) {
  return findReservedSlugViolations(collectApplicationSources(root));
}
