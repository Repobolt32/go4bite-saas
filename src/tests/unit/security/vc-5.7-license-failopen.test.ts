// @vitest-environment node
/**
 * VC-5.7 — license enforcement must fail safe, not free-forever.
 *
 * Attack: block egress to the license service (or deploy without license env).
 * The old code returned `fail_open` forever (1 min cache) and treated
 * `unconfigured` as unlimited, so ordering kept working indefinitely.
 *
 * Policy: a fail-open verdict is bounded by LICENSE_FAIL_OPEN_MAX_MS
 * (default 6h); once the budget is exhausted the state is `locked` and
 * orders are refused. Production with missing license env is locked.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const fetchMock = vi.fn();

describe('VC-5.7 bounded license fail-open', () => {
  const ORIGINAL = { ...process.env };

  beforeEach(() => {
    vi.resetModules();
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockReset();
    process.env.NEXT_PUBLIC_RESTO_ID = 'demo-resto';
    process.env.NEXT_PUBLIC_LICENSE_URL = 'https://license.supabase.co';
    process.env.NEXT_PUBLIC_LICENSE_ANON_KEY = 'anon-key';
    delete process.env.LICENSE_ALLOW_UNCONFIGURED;
  });

  afterEach(() => {
    process.env = { ...ORIGINAL };
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function mockRow(row: Record<string, unknown> | null) {
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: () => Promise.resolve(row ? [row] : []),
    });
  }

  it('stays fail_open inside the budget, then locks once the budget is exhausted', async () => {
    process.env.LICENSE_FAIL_OPEN_MAX_MS = '120000'; // 2 minutes
    fetchMock.mockRejectedValue(new Error('egress blocked'));
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const nowSpy = vi.spyOn(Date, 'now');
    let now = 1_000_000_000;
    nowSpy.mockImplementation(() => now);
    try {
      const { checkLicense } = await import('@/lib/license');
      expect((await checkLicense()).state).toBe('fail_open');

      now += 60_000;
      expect((await checkLicense()).state).toBe('fail_open');

      now += 61_000;
      expect((await checkLicense()).state).toBe('locked');

      const output = errSpy.mock.calls.flat().join(' ');
      expect(output).toContain('[license][ALERT]');
      expect(output.toLowerCase()).toContain('fail-open budget');
    } finally {
      nowSpy.mockRestore();
      errSpy.mockRestore();
    }
  });

  it('a successful check resets the fail-open budget', async () => {
    process.env.LICENSE_FAIL_OPEN_MAX_MS = '120000';
    const nowSpy = vi.spyOn(Date, 'now');
    let now = 2_000_000_000;
    nowSpy.mockImplementation(() => now);
    try {
      const { checkLicense } = await import('@/lib/license');

      fetchMock.mockRejectedValueOnce(new Error('egress blocked'));
      expect((await checkLicense()).state).toBe('fail_open');

      now += 60_000;
      mockRow({ plan_expiry: '2999-01-01', active: true });
      expect((await checkLicense()).state).toBe('active');

      // A new outage gets a fresh budget instead of inheriting the old clock.
      fetchMock.mockRejectedValueOnce(new Error('egress blocked again'));
      expect((await checkLicense()).state).toBe('fail_open');
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('locks production when license env is unset (unconfigured is not unlimited)', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    delete process.env.NEXT_PUBLIC_RESTO_ID;
    delete process.env.NEXT_PUBLIC_LICENSE_URL;
    delete process.env.NEXT_PUBLIC_LICENSE_ANON_KEY;
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const { getLicenseState } = await import('@/lib/license');
      expect(await getLicenseState()).toBe('locked');
      expect(fetchMock).not.toHaveBeenCalled();
      const output = errSpy.mock.calls.flat().join(' ');
      expect(output.toLowerCase()).toContain('unconfigured');
    } finally {
      errSpy.mockRestore();
    }
  });

  it('keeps unconfigured non-blocking outside production (local/dev clones)', async () => {
    vi.stubEnv('NODE_ENV', 'test');
    delete process.env.NEXT_PUBLIC_RESTO_ID;
    const { getLicenseState } = await import('@/lib/license');
    expect(await getLicenseState()).toBe('unconfigured');
  });

  it('allows an explicit LICENSE_ALLOW_UNCONFIGURED escape hatch', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    process.env.LICENSE_ALLOW_UNCONFIGURED = 'true';
    delete process.env.NEXT_PUBLIC_RESTO_ID;
    const { getLicenseState } = await import('@/lib/license');
    expect(await getLicenseState()).toBe('unconfigured');
  });
});
