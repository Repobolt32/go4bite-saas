import * as util from 'node:util';
import dotenv from 'dotenv';
dotenv.config();

// Supabase clients are lazy proxies: import never throws (build-safe), first
// use throws on missing env. Give tests explicit test values unless real ones
// are provided via .env.
process.env.NEXT_PUBLIC_SUPABASE_URL ||= 'https://test.supabase.co';
process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||= 'test-publishable-key';
process.env.SUPABASE_SECRET_KEY ||= 'test-secret-key';

// Auth hardening (Goal 3): login refuses when ADMIN_PASSWORD/JWT_SECRET are
// missing. Provide test-only defaults so unit tests exercise logic, not config.
process.env.ADMIN_PASSWORD ||= 'test-admin-password';
process.env.JWT_SECRET ||= 'test-jwt-secret';

// Identity: cart storage uses a fixed versioned key ('resto_cart_v2').
// Storage is per-origin and each restaurant gets its own deployment, so no
// per-restaurant key derivation is needed. Default resto name for branding.
process.env.NEXT_PUBLIC_RESTO_NAME ||= 'Resto';

// Geo hardening: createOrder requires restaurant coordinates. Provide
// test-only defaults so unit tests exercise logic, not config.
process.env.NEXT_PUBLIC_RESTO_LAT ||= '24.8';
process.env.NEXT_PUBLIC_RESTO_LNG ||= '85.0';

// Payments: signature/refund paths require Razorpay keys. Provide test-only
// defaults (unit tests mock the SDK; per-test deletes still work).
process.env.RAZORPAY_KEY_ID ||= 'rzp_test_unit';
process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID ||= 'rzp_test_unit';
process.env.RAZORPAY_KEY_SECRET ||= 'test_secret';
process.env.RAZORPAY_WEBHOOK_SECRET ||= 'whsec_test';
// Unit tests exercise the COD flow; the repo `.env` ships COD disabled, which
// would otherwise hide the COD button in component tests. Suites that assert
// the gate itself (`vc-3.1-cod-gate`) set 'false'/unset explicitly.
process.env.NEXT_PUBLIC_ENABLE_COD = 'true';

// Polyfill for TextEncoder/TextDecoder (required by some tools in Node environment)
if (typeof global.TextEncoder === 'undefined') {
  const { TextEncoder: TE, TextDecoder: TD } = util as unknown as {
    TextEncoder: typeof global.TextEncoder;
    TextDecoder: typeof global.TextDecoder;
  };
  global.TextEncoder = TE;
  global.TextDecoder = TD;
}
