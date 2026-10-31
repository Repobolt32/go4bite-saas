import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

describe('G-3: Supabase clients fail loudly if env vars missing (lazy proxy)', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.resetModules();
    process.env = { ...originalEnv };
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.resetModules();
  });

  // Design: module import never throws (build-safe: `next build` runs without
  // Supabase env); the first property access creates the client and throws.
  it('supabase.ts throws on first use when NEXT_PUBLIC_SUPABASE_URL is missing', async () => {
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    const mod = await import('@/lib/supabase');
    expect(() => (mod.supabase as unknown as { from: unknown }).from).toThrow(
      'NEXT_PUBLIC_SUPABASE_URL'
    );
  });

  it('supabase.ts throws on first use when anon key is missing', async () => {
    delete process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
    delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    const mod = await import('@/lib/supabase');
    expect(() => (mod.supabase as unknown as { from: unknown }).from).toThrow(
      'NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY'
    );
  });

  it('supabaseAdmin.ts throws on first use when NEXT_PUBLIC_SUPABASE_URL is missing', async () => {
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    const mod = await import('@/lib/supabaseAdmin');
    expect(() => (mod.supabaseAdmin as unknown as { from: unknown }).from).toThrow(
      'NEXT_PUBLIC_SUPABASE_URL'
    );
  });

  it('supabaseAdmin.ts throws on first use when service role key is missing', async () => {
    delete process.env.SUPABASE_SECRET_KEY;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    const mod = await import('@/lib/supabaseAdmin');
    expect(() => (mod.supabaseAdmin as unknown as { from: unknown }).from).toThrow(
      'SUPABASE_SECRET_KEY'
    );
  });
});
