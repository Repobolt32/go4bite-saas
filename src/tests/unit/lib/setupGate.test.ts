import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { setupEnvAllowed, verifySetupToken } from '@/lib/setupGate';

const KEYS = ['NODE_ENV', 'VERCEL', 'SETUP_TOKEN'] as const;
let saved: Record<string, string | undefined>;

beforeEach(() => { saved = {}; for (const k of KEYS) saved[k] = process.env[k]; });
afterEach(() => { for (const k of KEYS) { saved[k] === undefined ? delete process.env[k] : (process.env[k] = saved[k]); } });

describe('setupEnvAllowed', () => {
  it('allows dev with SETUP_TOKEN set', () => {
    process.env.NODE_ENV = 'development'; delete process.env.VERCEL; process.env.SETUP_TOKEN = 'tok';
    expect(setupEnvAllowed()).toBe(true);
  });
  it('blocks production', () => {
    process.env.NODE_ENV = 'production'; process.env.SETUP_TOKEN = 'tok';
    expect(setupEnvAllowed()).toBe(false);
  });
  it('blocks vercel deploys', () => {
    process.env.NODE_ENV = 'development'; process.env.VERCEL = '1'; process.env.SETUP_TOKEN = 'tok';
    expect(setupEnvAllowed()).toBe(false);
  });
  it('blocks when SETUP_TOKEN unset', () => {
    process.env.NODE_ENV = 'development'; delete process.env.SETUP_TOKEN;
    expect(setupEnvAllowed()).toBe(false);
  });
});

describe('verifySetupToken', () => {
  it('accepts exact token', () => {
    process.env.SETUP_TOKEN = 'right-token';
    expect(verifySetupToken('right-token')).toBe(true);
  });
  it('rejects wrong/empty token', () => {
    process.env.SETUP_TOKEN = 'right-token';
    expect(verifySetupToken('wrong')).toBe(false);
    expect(verifySetupToken('')).toBe(false);
  });
});
