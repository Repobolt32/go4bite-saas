import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

/**
 * Static-gate rules for the WhatsApp order-recovery surface.
 *
 * These live in a pure module (root parameter, no top-level side effects) so
 * the gates can be exercised against fixture trees in unit tests, not only
 * against the real repository.
 */

/** The retired phone-only lookup. It must never return as a public action. */
export const PHONE_ONLY_RECOVERY_ACTION = 'recoverOrdersByPhone';

const SCAN_ROOTS = ['src', 'docs', 'supabase/migrations'];
const ROOT_FILES = ['.env.example', 'README.md'];

const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  '.next',
  'coverage',
  'test-results',
  'playwright-report',
  'release',
  'out',
  'android',
  '.gradle',
]);

const TEXT_FILE = /\.(ts|tsx|js|jsx|mjs|cjs|md|mdx|sql|json|toml|txt|yml|yaml|example)$/i;
const RECOVERY_RELATED = /recover/i;
const FORBIDDEN_CHANNEL = /\b(SMS|MSG91|DLT)\b/i;

function walkTextFiles(dir, root = dir) {
  const out = [];
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir)) {
    if (SKIP_DIRS.has(entry)) continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      out.push(...walkTextFiles(full, root));
    } else if (TEXT_FILE.test(entry)) {
      out.push(relative(root, full).split('\\').join('/'));
    }
  }
  return out;
}

/**
 * Read every text file the recovery gates care about under `root`.
 * Missing roots are ignored so a fixture tree only needs the files it asserts.
 */
export function collectRecoveryScanEntries(root) {
  const entries = [];
  for (const dir of SCAN_ROOTS) {
    for (const rel of walkTextFiles(join(root, dir))) {
      entries.push({
        path: `${dir}/${rel}`,
        text: readFileSync(join(root, dir, rel), 'utf8'),
      });
    }
  }
  for (const name of ROOT_FILES) {
    const full = join(root, name);
    if (existsSync(full)) {
      entries.push({ path: name, text: readFileSync(full, 'utf8') });
    }
  }
  return entries;
}

/**
 * The phone-only lookup is banned everywhere under `src/`, including tests and
 * comments: a reintroduced action or a stale import both fail the gate.
 */
export function findPhoneOnlyRecoveryReferences(entries) {
  return entries
    .filter(({ text }) => text.includes(PHONE_ONLY_RECOVERY_ACTION))
    .map(({ path }) => path);
}

/**
 * A file belongs to the order-recovery surface when its path or its content
 * names recovery. The content anchor matters because the feature's environment
 * variables and setup notes land in otherwise generic docs (DEPLOYMENT.md,
 * WHATSAPP-SETUP.md, .env.example).
 */
export function isRecoverySurface({ path, text }) {
  return RECOVERY_RELATED.test(path) || RECOVERY_RELATED.test(text);
}

/**
 * The recovery flow is WhatsApp-only by decision. SMS/MSG91/DLT language in
 * its source, tests, migrations, or documentation fails the gate, so a second
 * channel cannot be added quietly.
 */
export function findForbiddenChannelReferences(entries) {
  return entries
    .filter((entry) => isRecoverySurface(entry) && FORBIDDEN_CHANNEL.test(entry.text))
    .map(({ path }) => path);
}

/** Offending paths for the phone-only-backdoor gate, or [] when clean. */
export function runPhoneOnlyRecoveryGate(root) {
  return findPhoneOnlyRecoveryReferences(collectRecoveryScanEntries(root));
}

/**
 * Offending paths for the WhatsApp-only gate, or [] when clean. Test files are
 * excluded: a recovery test may assert that no SMS path exists.
 */
export function runWhatsAppOnlyRecoveryGate(root) {
  const entries = collectRecoveryScanEntries(root).filter(
    (entry) => !entry.path.startsWith('src/tests/'),
  );
  return findForbiddenChannelReferences(entries);
}
