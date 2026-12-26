import { hkdfSync } from 'node:crypto';
import { SignJWT } from 'jose';

/**
 * #133 page-load measurement helpers (go4bite-saas).
 *
 * Tenant routes live under `/<slug>` (storefront) and `/<slug>/admin`
 * (owner dashboard), and admins authenticate with the account/membership-bound
 * `__Host-admin_session` JWT (see src/tests/e2e/authTokens.ts). This harness
 * mirrors that token contract instead of the legacy role-secret epoch.
 */

export const ADMIN_SESSION_COOKIE = '__Host-admin_session';
export const JWT_ISSUER = 'go4bite';
export const JWT_AUDIENCE = 'go4bite:admin';

export const ADMIN_PATH_SUFFIXES = [
  '/admin/orders',
  '/admin/menu',
  '/admin/reports',
  '/admin/cancelled-orders',
  '/admin/riders',
  '/admin/settings',
  '/admin/settlements',
  '/admin/offers',
  '/admin/plan',
];

export const PUBLIC_PATH_SUFFIXES = [
  '',
  '/checkout',
  '/track',
  '/rider/login',
  '/admin/login',
];

// Mirrors src/lib/tenantSlug.ts — kept in sync by src/tests/unit/scripts/measurePageLoad.test.ts.
export const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;

export const RESERVED_SLUGS = new Set([
  'admin',
  'checkout',
  'track',
  't',
  'rider',
  'api',
  'platform',
  'setup',
  'privacy',
  'terms',
  'manifest.webmanifest',
  'favicon.ico',
  '_next',
  'assets',
  'static',
  'cdn',
  'status',
  'docs',
]);

export function normalizeTenantSlug(raw) {
  if (!raw) return null;
  const slug = raw.trim().toLowerCase();
  if (!slug || RESERVED_SLUGS.has(slug) || !SLUG_RE.test(slug)) return null;
  return slug;
}

/** Same env derivation as `e2eTenantSlug()` in src/tests/e2e/e2eMenuSeed.ts. */
export function resolveTenantSlug(env = process.env) {
  const slug =
    normalizeTenantSlug(env.E2E_TENANT_SLUG) ??
    normalizeTenantSlug(env.NEXT_PUBLIC_RESTO_ID);
  if (!slug) {
    throw new Error(
      'Cannot derive a tenant slug: set E2E_TENANT_SLUG or a slug-shaped NEXT_PUBLIC_RESTO_ID.',
    );
  }
  return slug;
}

export function resolveOwnerEmail(env = process.env) {
  return (env.E2E_OWNER_EMAIL || 'e2e-owner@example.test').trim().toLowerCase();
}

export function buildMeasureRoutes(slug) {
  const prefix = `/${slug}`;
  return [
    ...ADMIN_PATH_SUFFIXES.map((suffix) => ({ route: `${prefix}${suffix}`, auth: true })),
    ...PUBLIC_PATH_SUFFIXES.map((suffix) => ({ route: `${prefix}${suffix}`, auth: false })),
  ];
}

export function parseMeasureArgs(argv) {
  let baseUrl = process.env.MEASURE_BASE_URL || 'http://localhost:3100';
  let runs = 3;
  let jsonOnly = false;
  let skipBrowser = false;
  let outPath = null;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--base-url' && argv[i + 1]) {
      baseUrl = argv[++i];
    } else if (arg.startsWith('--base-url=')) {
      baseUrl = arg.slice('--base-url='.length);
    } else if (arg === '--runs' && argv[i + 1]) {
      const parsedRuns = Number.parseInt(argv[++i], 10);
      runs = Number.isFinite(parsedRuns) ? Math.max(1, parsedRuns) : 3;
    } else if (arg.startsWith('--runs=')) {
      const parsedRuns = Number.parseInt(arg.slice('--runs='.length), 10);
      runs = Number.isFinite(parsedRuns) ? Math.max(1, parsedRuns) : 3;
    } else if (arg === '--json') {
      jsonOnly = true;
    } else if (arg === '--no-browser') {
      skipBrowser = true;
    } else if (arg === '--out' && argv[i + 1]) {
      outPath = argv[++i];
    } else if (arg.startsWith('--out=')) {
      outPath = arg.slice('--out='.length);
    }
  }

  return {
    baseUrl: baseUrl.replace(/\/+$/, ''),
    runs,
    jsonOnly,
    skipBrowser,
    outPath,
  };
}

export function deriveAdminSecret(env = process.env) {
  const override = env.JWT_ADMIN_SECRET;
  if (override) return new TextEncoder().encode(override);

  const jwtSecret = env.JWT_SECRET;
  if (!jwtSecret) {
    throw new Error('JWT_SECRET (or JWT_ADMIN_SECRET) is required to mint an admin session.');
  }

  return new Uint8Array(
    hkdfSync(
      'sha256',
      new TextEncoder().encode(jwtSecret),
      new TextEncoder().encode('go4bite-jwt-v2'),
      new TextEncoder().encode('go4bite:admin'),
      32,
    ),
  );
}

/**
 * Mint an admin session JWT with the same claims `mintAdminToken()` uses:
 * account (`sub`), tenant (`restaurant_id`), membership epoch (`tv`), and
 * account epoch (`atv`). Never reads the retired `admin_session_state`.
 */
export async function signAdminSessionToken(claims, env = process.env) {
  const accountId = claims?.accountId;
  const tenantId = claims?.tenantId;
  if (!accountId || !tenantId) {
    throw new Error('signAdminSessionToken requires accountId and tenantId');
  }
  return new SignJWT({
    role: 'admin',
    sub: accountId,
    restaurant_id: tenantId,
    tv: typeof claims.membershipEpoch === 'number' ? claims.membershipEpoch : 0,
    atv: typeof claims.accountTokenVersion === 'number' ? claims.accountTokenVersion : 0,
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer(JWT_ISSUER)
    .setAudience(JWT_AUDIENCE)
    .setIssuedAt()
    .setExpirationTime('1h')
    .sign(deriveAdminSecret(env));
}

export function median(values) {
  const valid = values.filter((v) => typeof v === 'number' && Number.isFinite(v)).sort((a, b) => a - b);
  if (valid.length === 0) return null;
  const mid = Math.floor(valid.length / 2);
  return valid.length % 2 === 1
    ? Math.round(valid[mid] * 10) / 10
    : Math.round(((valid[mid - 1] + valid[mid]) / 2) * 10) / 10;
}

function fmtNum(val, suffix = '') {
  if (val === null || val === undefined || Number.isNaN(val)) return '-';
  return `${val}${suffix}`;
}

export function formatMeasurementTable(report) {
  const headers = [
    'Route',
    'Group',
    'Status',
    'TTFB',
    'Total',
    'HTML KB',
    'Script KB',
    'FCP',
    'LCP',
    'Actions',
    'Admin GETs',
  ];

  const rows = report.routes.map((r) => [
    r.route,
    r.auth ? 'admin' : 'public',
    String(r.status ?? '-'),
    fmtNum(r.ttfbMs, ' ms'),
    fmtNum(r.totalMs, ' ms'),
    r.htmlBytes != null ? (r.htmlBytes / 1024).toFixed(1) : '-',
    fmtNum(r.scriptKb),
    fmtNum(r.fcpMs, ' ms'),
    fmtNum(r.lcpMs, ' ms'),
    fmtNum(r.actionCount),
    fmtNum(r.adminApiGetCount),
  ]);

  const widths = headers.map((h, col) =>
    Math.max(h.length, ...rows.map((row) => row[col].length)),
  );

  const renderRow = (cells) =>
    cells.map((cell, i) => (i <= 1 ? cell.padEnd(widths[i]) : cell.padStart(widths[i]))).join(' | ');

  const sep = widths.map((w) => '-'.repeat(w)).join('-+-');
  const lines = [
    `Base URL: ${report.baseUrl} | Runs/route: ${report.runs} | Measured: ${report.measuredAt}`,
    renderRow(headers),
    sep,
    ...rows.map(renderRow),
  ];

  if (report.clientNav) {
    lines.push(
      '',
      `Client nav (${report.clientNav.from} -> ${report.clientNav.to}): ${report.clientNav.actionCount} Server Actions, ${report.clientNav.adminApiGetCount} /api/admin GETs (${report.clientNav.durationMs} ms)`,
    );
  }

  return lines.join('\n');
}
