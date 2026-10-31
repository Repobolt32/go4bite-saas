import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@/lib/license', () => ({
  getLicenseState: vi.fn(),
}));
vi.mock('@/lib/logger', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}));

import { getLicenseState } from '@/lib/license';
import { getPublicLicenseState } from '@/app/actions/licenseActions';

describe('getPublicLicenseState', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns locked:true only for locked state', async () => {
    vi.mocked(getLicenseState).mockResolvedValue('locked');
    await expect(getPublicLicenseState()).resolves.toEqual({ locked: true });
  });

  it('returns locked:false for grace (customers keep ordering)', async () => {
    vi.mocked(getLicenseState).mockResolvedValue('grace');
    await expect(getPublicLicenseState()).resolves.toEqual({ locked: false });
  });

  it('returns locked:false for active', async () => {
    vi.mocked(getLicenseState).mockResolvedValue('active');
    await expect(getPublicLicenseState()).resolves.toEqual({ locked: false });
  });

  it('returns locked:false for unconfigured', async () => {
    vi.mocked(getLicenseState).mockResolvedValue('unconfigured');
    await expect(getPublicLicenseState()).resolves.toEqual({ locked: false });
  });

  it('fails open (locked:false) when the license check throws', async () => {
    vi.mocked(getLicenseState).mockRejectedValue(new Error('central down'));
    await expect(getPublicLicenseState()).resolves.toEqual({ locked: false });
  });

  it('never exposes state names other than the boolean', async () => {
    vi.mocked(getLicenseState).mockResolvedValue('grace');
    const result = await getPublicLicenseState();
    expect(Object.keys(result)).toEqual(['locked']);
  });
});
