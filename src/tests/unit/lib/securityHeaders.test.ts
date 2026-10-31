import { describe, it, expect } from 'vitest';
import nextConfig from '../../../../next.config';

// Template identity: production origins come from NEXT_PUBLIC_ALLOWED_ORIGINS
// (one clone = one restaurant). Pin it here so expectations are deterministic
// regardless of the developer's local .env.
process.env.NEXT_PUBLIC_ALLOWED_ORIGINS ||= 'https://resto-template.vercel.app';
const TEST_ORIGIN = process.env.NEXT_PUBLIC_ALLOWED_ORIGINS.split(',')[0].trim();
const TEST_HOST = new URL(TEST_ORIGIN).host;

type HeaderRule = {
  source: string;
  headers: { key: string; value: string }[];
};

async function getHeadersForEnv(nodeEnv: 'production' | 'development'): Promise<HeaderRule[]> {
  const prev = process.env.NODE_ENV;
  process.env.NODE_ENV = nodeEnv;
  try {
    return (await nextConfig.headers()) as unknown as HeaderRule[];
  } finally {
    process.env.NODE_ENV = prev;
  }
}

function ruleFor(rules: HeaderRule[], source: string): HeaderRule | undefined {
  return rules.find((r) => r.source === source);
}

function headerValue(rule: HeaderRule | undefined, key: string): string | undefined {
  return rule?.headers.find((h) => h.key === key)?.value;
}

describe('BUG-023: security headers per environment', () => {
  it('production rider CSP contains zero non-HTTPS origins (no LAN IP, no trycloudflare)', async () => {
    const rules = await getHeadersForEnv('production');
    const riderRule = ruleFor(rules, '/rider/:path*');
    expect(riderRule).toBeDefined();
    for (const h of riderRule!.headers) {
      if (h.key !== 'Content-Security-Policy') continue;
      expect(h.value).not.toContain('http://192.168.');
      expect(h.value).not.toContain('trycloudflare');
      expect(h.value).toContain(TEST_ORIGIN);
    }
  });

  it('development rider CSP keeps the LAN + tunnel dev origins (no over-tightening)', async () => {
    const rules = await getHeadersForEnv('development');
    const riderRule = ruleFor(rules, '/rider/:path*');
    expect(riderRule).toBeDefined();
    const scriptSrc = headerValue(riderRule, 'Content-Security-Policy');
    expect(scriptSrc).toContain('http://192.168.29.229:3000');
    expect(scriptSrc).toContain('https://*.trycloudflare.com');
  });

  it('production main CSP drops unsafe-eval from script-src (dev tooling only)', async () => {
    const rules = await getHeadersForEnv('production');
    const mainRule = ruleFor(rules, '/((?!rider|api/rider).*)');
    expect(mainRule).toBeDefined();
    const csp = headerValue(mainRule, 'Content-Security-Policy');
    expect(csp).toBeDefined();
    expect(csp).not.toContain("'unsafe-eval'");
    // unsafe-inline stays with recorded per-SDK rationale (Razorpay + Maps loaders)
    expect(csp).toContain("'unsafe-inline'");
  });

  it('production /api/rider CORS is restricted to the app origin (never *)', async () => {
    const rules = await getHeadersForEnv('production');
    const apiRule = ruleFor(rules, '/api/rider/:path*');
    expect(apiRule).toBeDefined();
    const acao = headerValue(apiRule, 'Access-Control-Allow-Origin');
    expect(acao).toBeDefined();
    expect(acao).not.toBe('*');
    expect(acao).toContain(TEST_ORIGIN);
  });

  it('both environments keep X-Frame-Options DENY and HSTS on the main surface', async () => {
    for (const env of ['production', 'development'] as const) {
      const rules = await getHeadersForEnv(env);
      const mainRule = ruleFor(rules, '/((?!rider|api/rider).*)');
      expect(headerValue(mainRule, 'X-Frame-Options')).toBe('DENY');
      expect(headerValue(mainRule, 'Strict-Transport-Security')).toBeDefined();
    }
  });

  describe('HUNT-H08: serverActions allowedOrigins per environment', () => {
    it('production allowedOrigins strictly narrows to production domain and drops wildcards/LAN IPs', () => {
      const prev = process.env.NODE_ENV;
      process.env.NODE_ENV = 'production';
      try {
        const origins = nextConfig.experimental?.serverActions?.allowedOrigins ?? [];
        expect(origins).toContain(TEST_HOST);
        expect(origins.some((o: string) => o.includes('*.vercel.app'))).toBe(false);
        expect(origins.some((o: string) => o.includes('192.168.'))).toBe(false);
        expect(origins.some((o: string) => o.includes('localhost'))).toBe(false);
      } finally {
        process.env.NODE_ENV = prev;
      }
    });

    it('development allowedOrigins includes localhost and LAN IP for dev testing', () => {
      const prev = process.env.NODE_ENV;
      process.env.NODE_ENV = 'development';
      try {
        const origins = nextConfig.experimental?.serverActions?.allowedOrigins ?? [];
        expect(origins).toContain(TEST_HOST);
        expect(origins).toContain('localhost:3000');
        expect(origins.some((o: string) => o.includes('192.168.'))).toBe(true);
      } finally {
        process.env.NODE_ENV = prev;
      }
    });
  });

  describe('HUNT-M14: Capacitor CSP alignment', () => {
    it('production rider CSP includes capacitor://localhost for native webview assets in default-src', async () => {
      const rules = await getHeadersForEnv('production');
      const riderRule = ruleFor(rules, '/rider/:path*');
      expect(riderRule).toBeDefined();
      const csp = headerValue(riderRule, 'Content-Security-Policy');
      expect(csp).toBeDefined();
      expect(csp).toContain(`default-src 'self' ${TEST_ORIGIN} capacitor://localhost`);
    });

    it("E2E-FINDING: rider CSP quotes 'self' as a keyword in both environments (bare self is an ignored hostname)", async () => {
      for (const env of ['production', 'development'] as const) {
        const rules = await getHeadersForEnv(env);
        const riderRule = ruleFor(rules, '/rider/:path*');
        const csp = headerValue(riderRule, 'Content-Security-Policy');
        expect(csp).toBeDefined();
        expect(csp).toMatch(/script-src[^;]*'self'/);
        expect(csp).toMatch(/default-src[^;]*'self'/);
        expect(csp).not.toMatch(/(^|\s)self(\s|;)/);
      }
    });

    it("E2E-FINDING: rider style-src allows Google Fonts (globals.css imports Fira Code)", async () => {
      for (const env of ['production', 'development'] as const) {
        const rules = await getHeadersForEnv(env);
        const riderRule = ruleFor(rules, '/rider/:path*');
        const csp = headerValue(riderRule, 'Content-Security-Policy');
        expect(csp).toBeDefined();
        expect(csp).toMatch(/style-src[^;]*https:\/\/fonts\.googleapis\.com/);
      }
    });
  });
});


