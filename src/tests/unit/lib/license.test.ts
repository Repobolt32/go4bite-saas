import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const fetchMock = vi.fn();

describe('license', () => {
  const ORIGINAL = { ...process.env };

  beforeEach(() => {
    vi.resetModules();
    vi.stubGlobal('fetch', fetchMock);
    process.env.NEXT_PUBLIC_RESTO_ID = 'demo-resto';
    process.env.NEXT_PUBLIC_LICENSE_URL = 'https://license.supabase.co';
    process.env.NEXT_PUBLIC_LICENSE_ANON_KEY = 'anon-key';
    fetchMock.mockReset();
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

  it('returns unconfigured when env vars are missing', async () => {
    delete process.env.NEXT_PUBLIC_RESTO_ID;
    const { checkLicense } = await import('@/lib/license');
    expect((await checkLicense()).state).toBe('unconfigured');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('returns active for unexpired plan', async () => {
    mockRow({ plan_expiry: '2999-01-01', active: true });
    const { checkLicense } = await import('@/lib/license');
    expect((await checkLicense()).state).toBe('active');
  });

  it('returns grace within 3 days of expiry', async () => {
    const d = new Date();
    d.setDate(d.getDate() - 2);
    mockRow({ plan_expiry: d.toISOString().slice(0, 10), active: true });
    const { checkLicense } = await import('@/lib/license');
    expect((await checkLicense()).state).toBe('grace');
  });

  it('returns locked beyond 3 days past expiry', async () => {
    const d = new Date();
    d.setDate(d.getDate() - 5);
    mockRow({ plan_expiry: d.toISOString().slice(0, 10), active: true });
    const { checkLicense } = await import('@/lib/license');
    expect((await checkLicense()).state).toBe('locked');
  });

  it('returns locked when active=false regardless of expiry', async () => {
    mockRow({ plan_expiry: '2999-01-01', active: false });
    const { checkLicense } = await import('@/lib/license');
    expect((await checkLicense()).state).toBe('locked');
  });

  it('returns locked when restaurant row not found', async () => {
    mockRow(null);
    const { checkLicense } = await import('@/lib/license');
    expect((await checkLicense()).state).toBe('locked');
  });

  it('fails open on network error', async () => {
    fetchMock.mockRejectedValue(new Error('network down'));
    const { checkLicense } = await import('@/lib/license');
    expect((await checkLicense()).state).toBe('fail_open');
  });

  it('fails open on non-ok response', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 500, json: () => Promise.resolve({}) });
    const { checkLicense } = await import('@/lib/license');
    expect((await checkLicense()).state).toBe('fail_open');
  });

  it('getLicenseState caches result for 6h', async () => {
    mockRow({ plan_expiry: '2999-01-01', active: true });
    const { getLicenseState } = await import('@/lib/license');
    await getLicenseState();
    await getLicenseState();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('getLicenseState re-checks fail_open after 60s, not after 6h (final review)', async () => {
    fetchMock.mockRejectedValueOnce(new Error('network down'));
    const nowSpy = vi.spyOn(Date, 'now');
    let now = 1_000_000_000;
    nowSpy.mockImplementation(() => now);
    const { getLicenseState } = await import('@/lib/license');

    expect(await getLicenseState()).toBe('fail_open');
    mockRow({ plan_expiry: '2999-01-01', active: true });
    now += 61_000;

    expect(await getLicenseState()).toBe('active');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    nowSpy.mockRestore();
  });

  it('getLicenseState honors a LICENSE_CACHE_TTL_MS override (E2E determinism)', async () => {
    process.env.LICENSE_CACHE_TTL_MS = '1000';
    mockRow({ plan_expiry: '2999-01-01', active: true });
    const nowSpy = vi.spyOn(Date, 'now');
    let now = 2_000_000_000;
    nowSpy.mockImplementation(() => now);
    const { getLicenseState } = await import('@/lib/license');

    await getLicenseState();
    await getLicenseState();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    now += 1_500;
    await getLicenseState();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    nowSpy.mockRestore();
  });

  it('fetches license row with select=* (forward-compatible)', async () => {
    mockRow({ plan_expiry: '2999-01-01', active: true });
    const { getLicensePlanInfo } = await import('@/lib/license');
    await getLicensePlanInfo();
    expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining('select=*'), expect.anything());
  });

  it('getLicensePlanInfo parses plan fields from full row', async () => {
    mockRow({
      plan_expiry: '2027-03-31',
      active: true,
      plan_id: 'starter',
      included_orders: 250,
      overage_rate: 2.5,
      price_locked: true,
    });
    const { getLicensePlanInfo } = await import('@/lib/license');
    const info = await getLicensePlanInfo();
    expect(info).toEqual({
      state: 'active',
      planId: 'starter',
      includedOrders: 250,
      overageRateINR: 2.5,
      priceLocked: true,
      priceINR: null,
      planExpiry: '2027-03-31',
    });
  });

  it('getLicensePlanInfo surfaces the stored locked price (S12)', async () => {
    mockRow({
      plan_expiry: '2027-03-31',
      active: true,
      plan_id: 'starter',
      included_orders: 250,
      overage_rate: 2.5,
      price_locked: true,
      locked_price_inr: 1499,
    });
    const { getLicensePlanInfo } = await import('@/lib/license');
    const info = await getLicensePlanInfo();
    expect(info?.priceLocked).toBe(true);
    expect(info?.priceINR).toBe(1499);
  });

  it('getLicensePlanInfo treats legacy rows (no plan fields) as unlimited', async () => {
    mockRow({ plan_expiry: '2999-01-01', active: true });
    const { getLicensePlanInfo } = await import('@/lib/license');
    const info = await getLicensePlanInfo();
    expect(info?.planId).toBeNull();
    expect(info?.includedOrders).toBeNull();
    expect(info?.overageRateINR).toBe(2.5);
    expect(info?.priceLocked).toBe(false);
  });

  it('getLicensePlanInfo returns null when unconfigured', async () => {
    delete process.env.NEXT_PUBLIC_RESTO_ID;
    const { getLicensePlanInfo } = await import('@/lib/license');
    await expect(getLicensePlanInfo()).resolves.toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('getLicensePlanInfo fails open to legacy defaults when central is down', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 500, json: () => Promise.resolve({}) });
    const { getLicensePlanInfo } = await import('@/lib/license');
    const info = await getLicensePlanInfo();
    expect(info?.state).toBe('fail_open');
    expect(info?.planId).toBeNull();
    expect(info?.priceLocked).toBe(false);
  });

  it('parses plan_expiry as IST end-of-day, not server-local midnight (S13)', async () => {
    const { parsePlanExpiryMs } = await import('@/lib/license');
    expect(new Date(parsePlanExpiryMs('2026-09-28')).toISOString()).toBe('2026-09-28T18:29:59.000Z');
  });

  it('getLicenseState does not serve a stale locked state after renewal (B1)', async () => {
    mockRow({ plan_expiry: '2026-01-01', active: true });
    const { getLicenseState } = await import('@/lib/license');
    expect(await getLicenseState()).toBe('locked');

    mockRow({ plan_expiry: '2999-01-01', active: true });
    expect(await getLicenseState()).toBe('active');
  });

  it('getLicenseState still caches active states (no fetch storm)', async () => {
    mockRow({ plan_expiry: '2999-01-01', active: true });
    const { getLicenseState } = await import('@/lib/license');
    await getLicenseState();
    await getLicenseState();
    await getLicenseState();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('logs an alert when the license transitions into locked (B3)', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      mockRow(null);
      const { checkLicense } = await import('@/lib/license');
      await checkLicense();
      const output = errSpy.mock.calls.flat().join(' ');
      expect(output).toContain('[license][ALERT]');
      expect(output).toContain('locked');
    } finally {
      errSpy.mockRestore();
    }
  });

  it('alerts once on the transition, not on every check while still locked', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      mockRow({ plan_expiry: '2026-01-01', active: true });
      const { getLicenseState } = await import('@/lib/license');
      await getLicenseState();
      const firstCount = errSpy.mock.calls.filter((c) => c.join(' ').includes('[license][ALERT]')).length;
      await getLicenseState();
      const secondCount = errSpy.mock.calls.filter((c) => c.join(' ').includes('[license][ALERT]')).length;
      expect(firstCount).toBe(1);
      expect(secondCount).toBe(1);
    } finally {
      errSpy.mockRestore();
    }
  });

  it('alerts again after recovering and then relapsing', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const { checkLicense } = await import('@/lib/license');
      mockRow({ plan_expiry: '2026-01-01', active: true });
      await checkLicense();
      mockRow({ plan_expiry: '2999-01-01', active: true });
      await checkLicense();
      mockRow({ plan_expiry: '2026-01-01', active: true });
      await checkLicense();
      const alerts = errSpy.mock.calls.filter((c) => c.join(' ').includes('[license][ALERT]'));
      expect(alerts).toHaveLength(2);
    } finally {
      errSpy.mockRestore();
    }
  });

  it('logs an alert when the license service is unreachable (A1 fail-open)', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      fetchMock.mockRejectedValue(new Error('network down'));
      const { checkLicense } = await import('@/lib/license');
      await checkLicense();
      const output = errSpy.mock.calls.flat().join(' ');
      expect(output).toContain('[license][ALERT]');
      expect(output).toContain('fail_open');
    } finally {
      errSpy.mockRestore();
    }
  });

  it('resetLicenseCache re-arms transition alerts (test hook)', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const { checkLicense, resetLicenseCache } = await import('@/lib/license');
      mockRow(null);
      await checkLicense();
      await checkLicense();
      expect(errSpy.mock.calls.filter((c) => c.join(' ').includes('[license][ALERT]'))).toHaveLength(1);
      resetLicenseCache();
      await checkLicense();
      expect(errSpy.mock.calls.filter((c) => c.join(' ').includes('[license][ALERT]'))).toHaveLength(2);
    } finally {
      errSpy.mockRestore();
    }
  });

  it('getLicensePlanInfo caches plan info for 5 minutes', async () => {
    mockRow({ plan_expiry: '2999-01-01', active: true, plan_id: 'starter', included_orders: 250 });
    const { getLicensePlanInfo, resetLicenseCache } = await import('@/lib/license');
    await getLicensePlanInfo();
    await getLicensePlanInfo();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    resetLicenseCache();
    await getLicensePlanInfo();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('getLicensePlanInfo does not cache a locked plan', async () => {
    mockRow({ plan_expiry: '2020-01-01', active: false });
    const { getLicensePlanInfo } = await import('@/lib/license');
    await getLicensePlanInfo();
    await getLicensePlanInfo();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
