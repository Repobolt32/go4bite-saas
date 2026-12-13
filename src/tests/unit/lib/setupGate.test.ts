import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { setupEnvAllowed, verifySetupToken } from '@/lib/setupGate';

const KEYS = ['NODE_ENV', 'VERCEL', 'SETUP_TOKEN'] as const;
let saved: Record<string, string | undefined>;

beforeEach(() => {
  saved = {};
  for (const k of KEYS) saved[k] = process.env[k];
});
afterEach(() => {
  for (const k of KEYS) {
    saved[k] === undefined ? delete process.env[k] : (process.env[k] = saved[k]);
  }
});

// S4-06 retired the setup-token path: no environment or token can enable it.
describe('setup gate retirement', () => {
  it('never allows the legacy setup environment, even in dev with a token', () => {
    process.env.NODE_ENV = 'development';
    delete process.env.VERCEL;
    process.env.SETUP_TOKEN = 'tok';
    expect(setupEnvAllowed()).toBe(false);
  });

  it('never accepts a setup token, even the exact configured value', () => {
    process.env.SETUP_TOKEN = 'right-token';
    expect(verifySetupToken('right-token')).toBe(false);
    expect(verifySetupToken('wrong')).toBe(false);
    expect(verifySetupToken('')).toBe(false);
  });
});
