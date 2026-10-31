import { describe, it, expect } from 'vitest';
import { slugify, assertSlug, renamePackageJson, renameElectronPackage, renameStringsXml, composeCloneEnv, shouldSkipCopy } from '../../../../scripts/lib/clone-lib.mjs';

describe('slugify/assertSlug', () => {
  it('slugifies', () => expect(slugify('Spice Garden')).toBe('spice-garden'));
  it('rejects bad slugs', () => {
    expect(() => assertSlug('Bad Slug!')).toThrow();
    expect(() => assertSlug('ab')).toThrow();
    expect(() => assertSlug('spice-garden')).not.toThrow();
  });
});

describe('renamePackageJson', () => {
  const pkg = { name: 'Resto', build: { appId: 'com.Resto.dashboard', productName: 'Resto Dashboard', win: {} }, scripts: { dev: 'next dev' } };
  it('rewrites name/appId/productName and keeps everything else', () => {
    const out = renamePackageJson(pkg, 'spice-garden', 'Spice Garden');
    expect(out.name).toBe('go4bite-spice-garden');
    expect(out.build.appId).toBe('com.spicegarden.dashboard');
    expect(out.build.productName).toBe('Spice Garden Dashboard');
    expect(out.build.win).toEqual({});
    expect(out.scripts.dev).toBe('next dev');
  });
});

describe('renameStringsXml', () => {
  it('renames both labels and XML-escapes', () => {
    const xml = '<string name="app_name">Resto Rider</string>\n<string name="title_activity_main">Resto Rider</string>';
    const out = renameStringsXml(xml, 'Biryani & Co Rider');
    expect(out).toContain('<string name="app_name">Biryani &amp; Co Rider</string>');
    expect(out).toContain('<string name="title_activity_main">Biryani &amp; Co Rider</string>');
  });
});

describe('composeCloneEnv', () => {
  const base = [
    'NEXT_PUBLIC_RESTO_NAME=Resto', 'ADMIN_PASSWORD=admin-password-here',
    'JWT_SECRET=base-jwt', 'CRON_SECRET=base-cron',
    'NEXT_PUBLIC_RAZORPAY_KEY_ID=rzp_test_old', 'RAZORPAY_KEY_ID=rzp_test_old',
    'NEXT_PUBLIC_LICENSE_URL=https://license.supabase.co',
    'CAPACITOR_SERVER_URL=https://old.vercel.app',
  ].join('\n');
  const input = {
    slug: 'spice-garden', name: 'Spice Garden', tagline: 'Fresh', city: 'Pune', phone: '+919812345678',
    lat: 18.52, lng: 73.85, radiusKm: 7, trialDays: 7, adminPassword: 'pw-12345678',
    supabaseUrl: 'https://abc.supabase.co', supabasePublishableKey: 'pub', supabaseSecretKey: 'sec',
    deployUrl: 'https://spice-garden.vercel.app',
  };
  it('overrides restaurant keys, regenerates secrets, clears stale razorpay + URLs', () => {
    const out = composeCloneEnv(base, input, { jwtSecret: 'new-jwt', cronSecret: 'new-cron' });
    expect(out).toContain('NEXT_PUBLIC_RESTO_NAME=Spice Garden');
    expect(out).toContain('NEXT_PUBLIC_RESTO_ID=spice-garden');
    expect(out).toContain('JWT_SECRET=new-jwt');
    expect(out).toContain('NEXT_PUBLIC_RAZORPAY_KEY_ID=');
    expect(out).not.toContain('rzp_test_old');
    expect(out).toContain('CAPACITOR_SERVER_URL=https://spice-garden.vercel.app');
    expect(out).toContain('NEXT_PUBLIC_CAPACITOR_SERVER_URL=https://spice-garden.vercel.app');
    expect(out).toContain('NEXT_PUBLIC_LICENSE_URL=https://license.supabase.co');
    expect(out).toContain('SUPABASE_SECRET_KEY=sec');
  });
  it('keeps razorpay when provided', () => {
    const out = composeCloneEnv(base, { ...input, razorpayKeyId: 'rzp_live_new', razorpayKeySecret: 's' }, { jwtSecret: 'j', cronSecret: 'c' });
    expect(out).toContain('NEXT_PUBLIC_RAZORPAY_KEY_ID=rzp_live_new');
  });
  it('keeps server and browser maps keys separate', () => {
    const out = composeCloneEnv(base, { ...input, mapsKey: 'server-key', browserMapsKey: 'browser-key' }, { jwtSecret: 'j', cronSecret: 'c' });
    expect(out).toContain('GOOGLE_MAPS_API_KEY=server-key');
    expect(out).toContain('NEXT_PUBLIC_GOOGLE_MAPS_API_KEY=browser-key');
  });
  it('never writes the server maps key into the public env', () => {
    const out = composeCloneEnv(base, { ...input, mapsKey: 'server-key' }, { jwtSecret: 'j', cronSecret: 'c' });
    const publicLine = out.split('\n').find(l => l.startsWith('NEXT_PUBLIC_GOOGLE_MAPS_API_KEY='));
    expect(publicLine).toBe('NEXT_PUBLIC_GOOGLE_MAPS_API_KEY=');
    expect(out).not.toContain('NEXT_PUBLIC_GOOGLE_MAPS_API_KEY=server-key');
  });
  it('enables COD for trial clones by default', () => {
    const out = composeCloneEnv(base, input, { jwtSecret: 'j', cronSecret: 'c' });
    expect(out).toContain('NEXT_PUBLIC_ENABLE_COD=true');
  });
  it('honours an explicit COD opt-out', () => {
    const out = composeCloneEnv(base, { ...input, enableCod: false }, { jwtSecret: 'j', cronSecret: 'c' });
    expect(out).toContain('NEXT_PUBLIC_ENABLE_COD=false');
  });
});

describe('shouldSkipCopy', () => {
  it('skips build/vendor dirs', () => {
    expect(shouldSkipCopy('node_modules')).toBe(true);
    expect(shouldSkipCopy('.next')).toBe(true);
    expect(shouldSkipCopy('.git')).toBe(true);
    expect(shouldSkipCopy('release')).toBe(true);
    expect(shouldSkipCopy('onboarding')).toBe(true);
    expect(shouldSkipCopy('redirect-app')).toBe(true);
    expect(shouldSkipCopy('src')).toBe(false);
  });
});
