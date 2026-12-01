import type { NextConfig } from "next";
import path from "path";
import fs from "fs";

const repoRoot = fs.existsSync(path.resolve(__dirname, "../../node_modules/next"))
  ? path.resolve(__dirname, "../..")
  : undefined;

// BUG-023 + template identity: production origins come ONLY from
// NEXT_PUBLIC_ALLOWED_ORIGINS (one clone = one restaurant = its own domains).
// Nothing below hardcodes a production domain, LAN IP, or tunnel host for the
// prod profile; dev-only origins stay inside the non-production branch.
function parseAllowedOrigins(): string[] {
  return (process.env.NEXT_PUBLIC_ALLOWED_ORIGINS || '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
}

function stripScheme(origin: string): string {
  return origin.replace(/^https?:\/\//, '').replace(/\/$/, '');
}

function toHttpsOrigin(origin: string): string {
  return origin.includes('://') ? origin : `https://${origin}`;
}

const nextConfig: NextConfig = {
  ...(repoRoot ? { turbopack: { root: repoRoot } } : {}),
  // Spec D9: electron packaging needs the standalone server bundle; Vercel builds stay default.
  ...(process.env.NEXT_OUTPUT === 'standalone' ? { output: 'standalone' as const } : {}),
  allowedDevOrigins: ['localhost:3000', '192.168.29.229', '192.168.29.229:3000'],
  // T-033: E2E runs a second (keyless) dev server on :3001 in the same project
  // dir. Next refuses two `next dev` processes sharing one dist dir, so the
  // keyless server gets its own via NEXT_DIST_DIR.
  distDir: process.env.NEXT_DIST_DIR || '.next',
  // BUG-062: gcpVertex.ts readFileSync resolves credential paths at runtime,
  // which makes the output-file tracer pull whole non-runtime trees into
  // serverless bundles (6.12MB). These trees are never imported by server
  // code; public/ + .next/static ship via CDN and scripts/copy-standalone.js
  // copies them explicitly for Electron.
  outputFileTracingExcludes: {
    '*': [
      'supabase/**',
      'docs/**',
      'scripts/**',
      'src/tests/**',
      'tests/**',
      'android/**',
      'electron/**',
      'public/**',
      'playwright-report/**',
      'test-results/**',
      // Build/output + non-runtime trees that a dynamic readFileSync path
      // makes the tracer pull into the bundle. `release/**` is electron-builder's
      // own output; including it recursively bloats the standalone bundle
      // (2.8GB) and the resulting NSIS installer. `config/**` is deliberately
      // NOT excluded — it is imported at runtime (config/restaurant).
      'release/**',
      'out/**',
      'onboarding/**',
      'artifacts/**',
      'ref/**',
      '*.log',
      '*.txt',
      '.env*',
    ],
  },
  experimental: {
    staleTimes: {
      dynamic: 30,
      static: 180,
    },
    optimizePackageImports: ['framer-motion'],
    serverActions: {
      bodySizeLimit: '10mb',
      // Getter (not a static array) so the profile follows NODE_ENV at access
      // time: production strictly narrows to configured domains, development
      // keeps localhost/LAN entries for on-device testing.
      get allowedOrigins() {
        const isProd = process.env.NODE_ENV === 'production';
        const configured = parseAllowedOrigins().map(stripScheme);
        const vercelProd = process.env.VERCEL_PROJECT_PRODUCTION_URL;
        const vercelExtra = vercelProd ? [stripScheme(vercelProd)] : [];
        if (isProd) return [...configured, ...vercelExtra];
        return [
          'localhost:3000',
          '*.localhost',
          '127.0.0.1',
          '127.0.0.1:3000',
          '192.168.29.229',
          '192.168.29.229:3000',
          '192.168.29.229:3001',
          ...configured,
        ];
      },
    }
  },

  images: {
    formats: ['image/avif', 'image/webp'],
    remotePatterns: [
      {
        protocol: 'https',
        hostname: 'images.unsplash.com',
      },
      {
        protocol: 'https',
        hostname: 'unsplash.com',
      },
      {
        protocol: 'https',
        hostname: 'picsum.photos',
      },
      {
        protocol: 'https',
        hostname: '**.pexels.com',
      },
      {
        protocol: 'https',
        hostname: 'pexels.com',
      },
      {
        protocol: 'https',
        hostname: 'pixabay.com',
      },
      {
        protocol: 'https',
        hostname: '*.supabase.co',
      },
    ],
  },
  async headers() {
    // BUG-023: dev-only origins (LAN dev server, cloudflared tunnel) and dev
    // CSP relaxations must never leak into the production header profile.
    const isProd = process.env.NODE_ENV === 'production';

    // Rider dev origins (local dev server + preview tunnel). The production
    // rider WebView loads the configured production origin (capacitor
    // server.url), so these are only needed in non-production builds.
    const riderDevOrigins = isProd
      ? []
      : [
          'http://192.168.29.229:3000',
          'http://192.168.29.229:3001',
          'https://*.trycloudflare.com',
        ];
    // Production rider origins = configured deployment domains; capacitor
    // scheme for native WebView assets.
    const riderOrigins = [
      // NOTE: 'self' MUST carry its quotes — bare self is parsed as a
      // hostname and silently ignored, which blanks the rider app.
      "'self'",
      ...parseAllowedOrigins().map(toHttpsOrigin),
      'capacitor://localhost',
      ...riderDevOrigins,
    ].join(' ');

    // 'unsafe-eval' is required by Next dev tooling (react-refresh) but not by
    // any production dependency — production drops it.
    const mainScriptSrc = isProd
      ? "script-src 'self' 'unsafe-inline' https://maps.googleapis.com https://maps.gstatic.com https://*.googleapis.com https://checkout.razorpay.com https://cdn.razorpay.com"
      : "script-src 'self' 'unsafe-eval' 'unsafe-inline' https://maps.googleapis.com https://maps.gstatic.com https://*.googleapis.com https://checkout.razorpay.com https://cdn.razorpay.com";

    // BUG-023 CORS: the rider WebView origin is the configured production
    // origin (capacitor server.url). Bearer JWT stays the auth gate; ACAO
    // narrows to that origin ('*' + Authorization allowed token replay from
    // any site).
    const configuredOrigins = parseAllowedOrigins().map(toHttpsOrigin);
    const riderApiAcao = isProd
      ? (configuredOrigins[0] ?? 'https://localhost')
      : 'http://localhost:3000';

    const sharedSecurityHeaders = [
      {
        key: 'Strict-Transport-Security',
        value: 'max-age=63072000; includeSubDomains; preload',
      },
      {
        key: 'X-Content-Type-Options',
        value: 'nosniff',
      },
      {
        key: 'Referrer-Policy',
        value: 'strict-origin-when-cross-origin',
      },
    ];

    return [
      // All other routes: strict CSP (excludes rider web app and api routes)
      {
        source: '/((?!rider|api/rider).*)',
        headers: [
          {
            key: 'Content-Security-Policy',
            value: [
              "default-src 'self'",
              mainScriptSrc,
              "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
              "img-src 'self' data: blob: https: https://maps.googleapis.com https://maps.gstatic.com https://*.googleapis.com https://*.gstatic.com https://*.razorpay.com",
              "font-src 'self' data: https://fonts.gstatic.com",
              "connect-src 'self' https://*.supabase.co wss://*.supabase.co https://api.razorpay.com https://lumberjack.razorpay.com https://maps.googleapis.com https://*.googleapis.com",
              "frame-ancestors 'none'",
              "frame-src 'self' https://*.google.com https://*.google.co.in https://api.razorpay.com https://checkout.razorpay.com",
            ].join('; ') + ';',
          },
          {
            key: 'X-Frame-Options',
            value: 'DENY',
          },
          ...sharedSecurityHeaders,
        ],
      },
      // Rider routes: relaxed CSP overrides global for Capacitor WebView
      {
        source: '/rider/:path*',
        headers: [
          {
            key: 'Content-Security-Policy',
            value: [
              `default-src ${riderOrigins}`,
              `script-src 'unsafe-eval' 'unsafe-inline' ${riderOrigins}`,
              `style-src 'self' 'unsafe-inline' https://fonts.googleapis.com ${riderOrigins}`,
              `img-src 'self' data: blob: https: ${riderOrigins}`,
              `font-src 'self' data: https://fonts.gstatic.com ${riderOrigins}`,
              `connect-src ${riderOrigins} https://*.supabase.co wss://*.supabase.co https://api.razorpay.com https://fcm.googleapis.com https://oauth2.googleapis.com`,
              `frame-ancestors 'self' capacitor://localhost http://localhost ${riderOrigins}`,
            ].join('; ') + ';',
          },
          ...sharedSecurityHeaders,
        ],
      },
      // API routes for rider: no frame restrictions, permissive connect
      {
        source: '/api/rider/:path*',
        headers: [
          {
            key: 'Content-Security-Policy',
            value: "default-src 'none'; frame-ancestors 'none';",
          },
          {
            key: 'Access-Control-Allow-Origin',
            value: riderApiAcao,
          },
          {
            key: 'Access-Control-Allow-Methods',
            value: 'POST, OPTIONS',
          },
          {
            key: 'Access-Control-Allow-Headers',
            value: 'Content-Type, Authorization',
          },
          ...sharedSecurityHeaders,
        ],
      },
    ];
  },
};

export default nextConfig;
