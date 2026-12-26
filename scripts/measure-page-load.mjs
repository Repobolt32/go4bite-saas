#!/usr/bin/env node
/**
 * #133 read-only page-load measurement harness (go4bite-saas).
 *
 * Measures slug-prefixed tenant routes (`/<slug>/admin/...` and public
 * `/<slug>/...`) with HTTP timing samples plus an optional Playwright pass for
 * FCP/LCP, script bytes, Server Action counts and `/api/admin/*` GET counts.
 * Mints a short-lived account/membership-bound admin session for the E2E owner
 * (same contract as src/tests/e2e/authTokens.ts). Never mutates data.
 *
 * Usage: npm run perf:measure -- [--base-url http://localhost:3100] [--runs 3]
 *        [--no-browser] [--json] [--out report.json]
 */
import dotenv from 'dotenv';
dotenv.config({ quiet: true });
import http from 'node:http';
import https from 'node:https';
import { writeFileSync } from 'node:fs';
import { createClient } from '@supabase/supabase-js';
import {
  ADMIN_SESSION_COOKIE,
  buildMeasureRoutes,
  formatMeasurementTable,
  median,
  normalizeTenantSlug,
  parseMeasureArgs,
  resolveOwnerEmail,
  resolveTenantSlug,
  signAdminSessionToken,
} from './lib/measure-page-load-lib.mjs';

async function resolveAdminSessionClaims(supabase, env = process.env) {
  const slug = resolveTenantSlug(env);
  const legacyId = env.NEXT_PUBLIC_RESTO_ID?.trim();

  let tenantId = null;
  if (legacyId) {
    const { data } = await supabase
      .from('restaurants')
      .select('id')
      .eq('restaurant_id', legacyId)
      .maybeSingle();
    if (data?.id) tenantId = data.id;
  }
  if (!tenantId) {
    const { data } = await supabase
      .from('restaurants')
      .select('id')
      .eq('slug', slug)
      .maybeSingle();
    if (data?.id) tenantId = data.id;
  }
  if (!tenantId) {
    throw new Error(
      `Cannot resolve the tenant restaurant for slug "${slug}" (set NEXT_PUBLIC_RESTO_ID or E2E_TENANT_SLUG).`,
    );
  }

  const ownerEmail = resolveOwnerEmail(env);
  const { data: account, error: accountError } = await supabase
    .from('accounts')
    .select('id, token_version, status')
    .eq('email', ownerEmail)
    .maybeSingle();
  if (accountError) {
    throw new Error(`Failed to read owner account ${ownerEmail}: ${accountError.message}`);
  }
  if (!account?.id) {
    throw new Error(`Owner account ${ownerEmail} is missing; seed the E2E owner first.`);
  }
  if (account.status !== 'active') {
    throw new Error(`Owner account ${ownerEmail} is not active.`);
  }

  const { data: member, error: memberError } = await supabase
    .from('restaurant_members')
    .select('token_version, status')
    .eq('restaurant_id', tenantId)
    .eq('account_id', account.id)
    .maybeSingle();
  if (memberError) {
    throw new Error(`Failed to read owner membership: ${memberError.message}`);
  }
  if (!member) {
    throw new Error(`Owner account ${ownerEmail} has no membership at the tenant restaurant.`);
  }
  if (member.status !== 'active') {
    throw new Error('Owner membership is not active.');
  }

  return {
    slug,
    tenantId,
    accountId: account.id,
    membershipEpoch: typeof member.token_version === 'number' ? member.token_version : 0,
    accountTokenVersion: typeof account.token_version === 'number' ? account.token_version : 0,
  };
}

function measureHttpOnce(targetUrl, cookieHeader) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(targetUrl);
    const transport = parsed.protocol === 'https:' ? https : http;
    const start = performance.now();

    const req = transport.request(
      parsed,
      {
        method: 'GET',
        headers: cookieHeader ? { Cookie: cookieHeader } : {},
      },
      (res) => {
        const ttfbMs = performance.now() - start;
        let bytes = 0;
        res.on('data', (chunk) => {
          bytes += chunk.length;
        });
        res.on('end', () => {
          const totalMs = performance.now() - start;
          resolve({
            status: res.statusCode ?? 0,
            ttfbMs,
            totalMs,
            htmlBytes: bytes,
          });
        });
      },
    );

    req.on('error', reject);
    req.setTimeout(20_000, () => {
      req.destroy(new Error(`HTTP timeout after 20s for ${parsed.pathname}`));
    });
    req.end();
  });
}

async function measureBrowserRoutes(baseUrl, routes, adminToken, slug) {
  const { chromium } = await import('@playwright/test');
  const browser = await chromium.launch({ headless: true });

  const results = new Map();
  let clientNav = null;

  try {
    const parsedBase = new URL(baseUrl);
    const context = await browser.newContext();
    await context.addCookies([
      {
        name: ADMIN_SESSION_COOKIE,
        value: adminToken,
        url: baseUrl,
        httpOnly: true,
        sameSite: 'Strict',
        secure: parsedBase.protocol === 'https:' || parsedBase.hostname === 'localhost' || parsedBase.hostname === '127.0.0.1',
      },
    ]);

    for (const entry of routes) {
      const page = await context.newPage();
      await page.addInitScript(() => {
        window.__measureVitals = { fcp: null, lcp: null };
        try {
          new PerformanceObserver((list) => {
            for (const item of list.getEntries()) {
              if (item.name === 'first-contentful-paint' && window.__measureVitals.fcp === null) {
                window.__measureVitals.fcp = item.startTime;
              }
            }
          }).observe({ type: 'paint', buffered: true });
        } catch {}
        try {
          new PerformanceObserver((list) => {
            const entries = list.getEntries();
            if (entries.length > 0) {
              window.__measureVitals.lcp = entries[entries.length - 1].startTime;
            }
          }).observe({ type: 'largest-contentful-paint', buffered: true });
        } catch {}
      });

      let actionCount = 0;
      let adminApiGetCount = 0;
      let totalBytes = 0;
      let scriptBytes = 0;
      let scriptCount = 0;

      page.on('request', (req) => {
        const method = req.method();
        const url = new URL(req.url());
        if (method === 'POST' && req.headers()['next-action']) {
          actionCount += 1;
        } else if (method === 'GET' && url.pathname.startsWith('/api/admin/')) {
          adminApiGetCount += 1;
        }
      });

      page.on('response', async (res) => {
        try {
          const req = res.request();
          const resourceType = req.resourceType();
          const headers = res.headers();
          const contentLen = Number.parseInt(headers['content-length'] || '', 10);
          let size = Number.isFinite(contentLen) && contentLen > 0 ? contentLen : 0;
          if (size === 0 && resourceType === 'script') {
            const buf = await res.body().catch(() => null);
            if (buf) size = buf.length;
          }
          totalBytes += size;
          if (resourceType === 'script') {
            scriptBytes += size;
            scriptCount += 1;
          }
        } catch {}
      });

      await page.goto(`${baseUrl}${entry.route}`, { waitUntil: 'networkidle', timeout: 25_000 }).catch(() => {});
      await page.waitForTimeout(400);

      const perf = await page.evaluate(() => {
        const v = window.__measureVitals || { fcp: null, lcp: null };
        const resources = performance.getEntriesByType('resource');
        let resTotalBytes = 0;
        let resScriptBytes = 0;
        let resScriptCount = 0;
        for (const r of resources) {
          const size = r.encodedBodySize || r.transferSize || 0;
          resTotalBytes += size;
          if (r.initiatorType === 'script' || /\.js(\?|$)/.test(r.name)) {
            resScriptBytes += size;
            resScriptCount += 1;
          }
        }
        return {
          fcpMs: v.fcp !== null ? Math.round(v.fcp * 10) / 10 : null,
          lcpMs: v.lcp !== null ? Math.round(v.lcp * 10) / 10 : null,
          resTotalBytes,
          resScriptBytes,
          resScriptCount,
        };
      });

      results.set(entry.route, {
        fcpMs: perf.fcpMs,
        lcpMs: perf.lcpMs,
        totalKb: Math.round(((perf.resTotalBytes || totalBytes) / 1024) * 10) / 10,
        scriptKb: Math.round(((perf.resScriptBytes || scriptBytes) / 1024) * 10) / 10,
        scriptCount: perf.resScriptCount || scriptCount,
        actionCount,
        adminApiGetCount,
      });

      await page.close();
    }

    // Measure client-side navigation: /<slug>/admin/menu -> orders link.
    const navFrom = `/${slug}/admin/menu`;
    const navPage = await context.newPage();
    await navPage.goto(`${baseUrl}${navFrom}`, { waitUntil: 'networkidle', timeout: 25_000 }).catch(() => {});
    await navPage.waitForTimeout(400);

    let navActionCount = 0;
    let navAdminApiGetCount = 0;
    navPage.on('request', (req) => {
      const method = req.method();
      const url = new URL(req.url());
      if (method === 'POST' && req.headers()['next-action']) {
        navActionCount += 1;
      } else if (method === 'GET' && url.pathname.startsWith('/api/admin/')) {
        navAdminApiGetCount += 1;
      }
    });

    const navStart = performance.now();
    const ordersLink = navPage.locator('a[href="/admin/orders"], a[href$="/admin/orders"]').first();
    if ((await ordersLink.count()) > 0) {
      await ordersLink.click();
      await navPage.waitForURL(/\/admin\/orders(?:\?|$)/, { timeout: 15_000 });
      await navPage.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => {});
      await navPage.waitForTimeout(400);
      clientNav = {
        from: navFrom,
        to: new URL(navPage.url()).pathname,
        durationMs: Math.round((performance.now() - navStart) * 10) / 10,
        actionCount: navActionCount,
        adminApiGetCount: navAdminApiGetCount,
      };
    }
    await navPage.close();
    await context.close();
  } finally {
    await browser.close();
  }

  return { results, clientNav };
}

async function main() {
  const opts = parseMeasureArgs(process.argv.slice(2));
  const env = process.env;

  const url = env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const key = (env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY)?.trim();
  if (!url || !key) {
    throw new Error('NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SECRET_KEY are required.');
  }
  const supabase = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const claims = await resolveAdminSessionClaims(supabase, env);
  const adminToken = await signAdminSessionToken(claims, env);
  const cookieHeader = `${ADMIN_SESSION_COOKIE}=${adminToken}`;
  const slug = normalizeTenantSlug(claims.slug) ?? claims.slug;
  const routeDefs = buildMeasureRoutes(slug);

  const httpResults = new Map();
  for (const entry of routeDefs) {
    const samples = [];
    for (let i = 0; i < opts.runs; i += 1) {
      samples.push(
        await measureHttpOnce(`${opts.baseUrl}${entry.route}`, entry.auth ? cookieHeader : ''),
      );
    }
    const last = samples[samples.length - 1];
    httpResults.set(entry.route, {
      status: last.status,
      ttfbMs: median(samples.map((s) => s.ttfbMs)),
      totalMs: median(samples.map((s) => s.totalMs)),
      htmlBytes: last.htmlBytes,
    });
  }

  let browserData = { results: new Map(), clientNav: null };
  if (!opts.skipBrowser) {
    browserData = await measureBrowserRoutes(opts.baseUrl, routeDefs, adminToken, slug);
  }

  const report = {
    baseUrl: opts.baseUrl,
    runs: opts.runs,
    measuredAt: new Date().toISOString(),
    routes: routeDefs.map((entry) => {
      const httpMetrics = httpResults.get(entry.route) || {};
      const browserMetrics = browserData.results.get(entry.route) || {};
      return {
        route: entry.route,
        auth: entry.auth,
        status: httpMetrics.status ?? null,
        ttfbMs: httpMetrics.ttfbMs ?? null,
        totalMs: httpMetrics.totalMs ?? null,
        htmlBytes: httpMetrics.htmlBytes ?? null,
        totalKb: browserMetrics.totalKb ?? null,
        scriptKb: browserMetrics.scriptKb ?? null,
        scriptCount: browserMetrics.scriptCount ?? null,
        fcpMs: browserMetrics.fcpMs ?? null,
        lcpMs: browserMetrics.lcpMs ?? null,
        actionCount: browserMetrics.actionCount ?? null,
        adminApiGetCount: browserMetrics.adminApiGetCount ?? null,
      };
    }),
    clientNav: browserData.clientNav,
  };

  if (opts.outPath) {
    writeFileSync(opts.outPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  }

  if (opts.jsonOnly) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(formatMeasurementTable(report));
    console.log('\n--- JSON ---');
    console.log(JSON.stringify(report, null, 2));
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : 'Measurement failed');
  process.exit(1);
});
