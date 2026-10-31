import { describe, it, expect, vi, afterEach } from 'vitest';

afterEach(() => vi.resetModules());

describe('next config standalone output (spec D9)', () => {
  it('enables output:standalone only when NEXT_OUTPUT=standalone', async () => {
    process.env.NEXT_OUTPUT = 'standalone';
    vi.resetModules();
    const mod = await import('../../../../next.config.ts');
    const cfg = (mod as { default: Record<string, unknown> }).default;
    expect(cfg.output).toBe('standalone');
    delete process.env.NEXT_OUTPUT;
  });

  it('keeps Vercel deploys on the default output', async () => {
    delete process.env.NEXT_OUTPUT;
    vi.resetModules();
    const mod = await import('../../../../next.config.ts');
    const cfg = (mod as { default: Record<string, unknown> }).default;
    expect(cfg.output).toBeUndefined();
  });
});
