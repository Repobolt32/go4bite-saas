// @vitest-environment node
/**
 * S4-06: the legacy setup page is unreachable and `platform` is a reserved
 * first segment, so `/platform` can never resolve as a restaurant slug.
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  notFound: () => {
    const error = new Error('NEXT_NOT_FOUND');
    throw error;
  },
}));

import SetupPage from '@/app/setup/page';
import { RESERVED_SLUGS, normalizeTenantSlug } from '@/lib/tenantSlug';

describe('legacy setup retirement', () => {
  it('renders 404 for every /setup request', () => {
    expect(() => SetupPage()).toThrow('NEXT_NOT_FOUND');
  });
});

describe('platform reserved slug', () => {
  it('reserves platform in the single slug definition', () => {
    expect(RESERVED_SLUGS.has('platform')).toBe(true);
  });

  it('never resolves platform (or its subpaths) as a tenant slug', () => {
    expect(normalizeTenantSlug('platform')).toBeNull();
    expect(normalizeTenantSlug(' Platform ')).toBeNull();
    // A real tenant-looking slug still normalizes.
    expect(normalizeTenantSlug('spice-garden')).toBe('spice-garden');
  });
});
