// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { jwtVerify } from 'jose';
import {
  ADMIN_PATH_SUFFIXES,
  ADMIN_SESSION_COOKIE,
  JWT_AUDIENCE,
  JWT_ISSUER,
  PUBLIC_PATH_SUFFIXES,
  RESERVED_SLUGS,
  SLUG_RE,
  buildMeasureRoutes,
  deriveAdminSecret,
  formatMeasurementTable,
  median,
  normalizeTenantSlug,
  parseMeasureArgs,
  resolveOwnerEmail,
  resolveTenantSlug,
  signAdminSessionToken,
} from '../../../../scripts/lib/measure-page-load-lib.mjs';
import {
  RESERVED_SLUGS as APP_RESERVED_SLUGS,
  SLUG_RE as APP_SLUG_RE,
  normalizeTenantSlug as appNormalizeTenantSlug,
} from '@/lib/tenantSlug';

describe('measure-page-load helpers', () => {
  it('covers all required authenticated admin and public routes', () => {
    expect(ADMIN_PATH_SUFFIXES).toEqual([
      '/admin/orders',
      '/admin/menu',
      '/admin/reports',
      '/admin/cancelled-orders',
      '/admin/riders',
      '/admin/settings',
      '/admin/settlements',
      '/admin/offers',
      '/admin/plan',
    ]);
    expect(PUBLIC_PATH_SUFFIXES).toEqual([
      '',
      '/checkout',
      '/track',
      '/rider/login',
      '/admin/login',
    ]);
    expect(ADMIN_SESSION_COOKIE).toBe('__Host-admin_session');
  });

  it('prefixes every measured route with the tenant slug and marks admin auth', () => {
    const routes = buildMeasureRoutes('demo');
    expect(routes).toHaveLength(ADMIN_PATH_SUFFIXES.length + PUBLIC_PATH_SUFFIXES.length);
    expect(routes.slice(0, ADMIN_PATH_SUFFIXES.length)).toEqual(
      ADMIN_PATH_SUFFIXES.map((suffix) => ({ route: `/demo${suffix}`, auth: true })),
    );
    expect(routes.slice(ADMIN_PATH_SUFFIXES.length)).toEqual(
      PUBLIC_PATH_SUFFIXES.map((suffix) => ({ route: `/demo${suffix}`, auth: false })),
    );
    expect(routes[0]).toEqual({ route: '/demo/admin/orders', auth: true });
    expect(routes.find((r) => r.route === '/demo')).toEqual({ route: '/demo', auth: false });
  });

  it('mirrors src/lib/tenantSlug.ts slug validation', () => {
    expect([...RESERVED_SLUGS].sort()).toEqual([...APP_RESERVED_SLUGS].sort());
    expect(SLUG_RE.source).toBe(APP_SLUG_RE.source);
    expect(SLUG_RE.flags).toBe(APP_SLUG_RE.flags);

    const samples = [
      'demo',
      'Demo',
      '  demo  ',
      'demo-1',
      'a',
      'a-b',
      '-demo',
      'demo-',
      'ab',
      'admin',
      'ADMIN',
      'checkout',
      'platform',
      'api',
      'my_shop',
      'a'.repeat(40),
      'a'.repeat(41),
      '',
      null,
      undefined,
    ];
    for (const sample of samples) {
      expect(normalizeTenantSlug(sample)).toBe(appNormalizeTenantSlug(sample));
    }
  });

  it('derives the tenant slug from E2E_TENANT_SLUG then NEXT_PUBLIC_RESTO_ID', () => {
    expect(resolveTenantSlug({ E2E_TENANT_SLUG: 'e2e-tenant', NEXT_PUBLIC_RESTO_ID: '12345' })).toBe(
      'e2e-tenant',
    );
    expect(resolveTenantSlug({ NEXT_PUBLIC_RESTO_ID: '12345' })).toBe('12345');
    expect(resolveTenantSlug({ NEXT_PUBLIC_RESTO_ID: 'My-Shop' })).toBe('my-shop');
    expect(() => resolveTenantSlug({ NEXT_PUBLIC_RESTO_ID: 'admin' })).toThrow();
    expect(() => resolveTenantSlug({})).toThrow();
  });

  it('resolves the owner email with the E2E default', () => {
    expect(resolveOwnerEmail({})).toBe('e2e-owner@example.test');
    expect(resolveOwnerEmail({ E2E_OWNER_EMAIL: ' Owner@Example.test ' })).toBe(
      'owner@example.test',
    );
  });

  it('parses CLI arguments and trims trailing slashes on baseUrl', () => {
    const parsed = parseMeasureArgs([
      '--base-url=http://127.0.0.1:3100/',
      '--runs',
      '5',
      '--json',
      '--no-browser',
      '--out',
      'report.json',
    ]);
    expect(parsed).toEqual({
      baseUrl: 'http://127.0.0.1:3100',
      runs: 5,
      jsonOnly: true,
      skipBrowser: true,
      outPath: 'report.json',
    });

    expect(parseMeasureArgs([])).toEqual({
      baseUrl: process.env.MEASURE_BASE_URL || 'http://localhost:3100',
      runs: 3,
      jsonOnly: false,
      skipBrowser: false,
      outPath: null,
    });
  });

  it('mints a verifiable account-bound admin session JWT using HKDF derivation', async () => {
    const env = { JWT_SECRET: 'unit-test-secret-do-not-use-in-prod-32chars' };
    const token = await signAdminSessionToken(
      {
        accountId: 'acct-1',
        tenantId: 'tenant-1',
        membershipEpoch: 4,
        accountTokenVersion: 9,
      },
      env,
    );
    const { payload } = await jwtVerify(token, deriveAdminSecret(env), {
      issuer: JWT_ISSUER,
      audience: JWT_AUDIENCE,
    });
    expect(JWT_ISSUER).toBe('go4bite');
    expect(JWT_AUDIENCE).toBe('go4bite:admin');
    expect(payload.role).toBe('admin');
    expect(payload.sub).toBe('acct-1');
    expect(payload.restaurant_id).toBe('tenant-1');
    expect(payload.tv).toBe(4);
    expect(payload.atv).toBe(9);
  });

  it('honors JWT_ADMIN_SECRET override and rejects incomplete claims or missing secrets', async () => {
    const env = { JWT_SECRET: 'unit-test-secret-do-not-use-in-prod-32chars' };
    expect(deriveAdminSecret(env)).not.toEqual(deriveAdminSecret({ ...env, JWT_SECRET: 'other-secret' }));
    expect(deriveAdminSecret({ JWT_ADMIN_SECRET: 'raw-override' })).toEqual(
      new TextEncoder().encode('raw-override'),
    );

    const overrideToken = await signAdminSessionToken(
      { accountId: 'acct-1', tenantId: 'tenant-1' },
      { JWT_ADMIN_SECRET: 'raw-override' },
    );
    const { payload } = await jwtVerify(
      overrideToken,
      new TextEncoder().encode('raw-override'),
      { issuer: JWT_ISSUER, audience: JWT_AUDIENCE },
    );
    expect(payload.tv).toBe(0);
    expect(payload.atv).toBe(0);

    await expect(signAdminSessionToken({ tenantId: 'tenant-1' }, env)).rejects.toThrow();
    await expect(signAdminSessionToken({ accountId: 'acct-1' }, env)).rejects.toThrow();
    expect(() => deriveAdminSecret({})).toThrow();
  });

  it('computes odd/even medians and formats table output cleanly', () => {
    expect(median([30, 10, 20])).toBe(20);
    expect(median([10, 40, 20, 30])).toBe(25);
    expect(median([])).toBeNull();
    expect(median([1.24, 1.26])).toBe(1.3);

    const table = formatMeasurementTable({
      baseUrl: 'http://127.0.0.1:3100',
      runs: 3,
      measuredAt: '2026-12-18T00:00:00.000Z',
      routes: [
        {
          route: '/demo/admin/orders',
          auth: true,
          status: 200,
          ttfbMs: 12,
          totalMs: 140,
          htmlBytes: 102400,
          scriptKb: 280.5,
          fcpMs: 410,
          lcpMs: 650,
          actionCount: 2,
          adminApiGetCount: 1,
        },
      ],
      clientNav: {
        from: '/demo/admin/menu',
        to: '/demo/admin/orders',
        durationMs: 250,
        actionCount: 1,
        adminApiGetCount: 1,
      },
    });
    expect(table).toContain('/demo/admin/orders');
    expect(table).toContain('280.5');
    expect(table).toContain('admin');
    expect(table).toContain(
      'Client nav (/demo/admin/menu -> /demo/admin/orders): 1 Server Actions, 1 /api/admin GETs',
    );
  });
});
