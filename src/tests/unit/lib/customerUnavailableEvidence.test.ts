import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  createSignedUrl: vi.fn(),
  from: vi.fn(),
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: {
    storage: {
      from: mocks.from,
    },
  },
}));

vi.mock('@/lib/logger', () => ({
  logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { mintCustomerUnavailableEvidenceSignedUrl } from '@/lib/customerUnavailableEvidence';

const TENANT = '11111111-1111-4111-8111-111111111111';
const ORDER = '10000000-0000-0000-0000-000000000001';
const CASE = '40000000-0000-4000-8000-000000000004';
const PATH = `${TENANT}/customer-unavailable/${ORDER}/${CASE}/evidence-abc.png`;

describe('#216 evidence signed URL helper', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.from.mockReturnValue({ createSignedUrl: mocks.createSignedUrl });
  });

  it('mints a 60-second signed URL for a tenant/case-prefixed object', async () => {
    mocks.createSignedUrl.mockResolvedValue({
      data: { signedUrl: 'https://storage.example/signed?expires=60' },
      error: null,
    });
    const res = await mintCustomerUnavailableEvidenceSignedUrl(TENANT, ORDER, CASE, PATH);
    expect(mocks.from).toHaveBeenCalledWith('customer-unavailable-evidence');
    expect(mocks.createSignedUrl).toHaveBeenCalledWith(PATH, 60);
    expect(res).toEqual({
      url: 'https://storage.example/signed?expires=60',
      expiresIn: 60,
    });
  });

  it('refuses cross-tenant, cross-order, traversal or missing paths without touching Storage', async () => {
    expect(
      await mintCustomerUnavailableEvidenceSignedUrl(
        TENANT,
        ORDER,
        CASE,
        PATH.replace(TENANT, '22222222-2222-4222-8222-222222222222'),
      ),
    ).toBeNull();
    expect(
      await mintCustomerUnavailableEvidenceSignedUrl(TENANT, 'other-order', CASE, PATH),
    ).toBeNull();
    expect(
      await mintCustomerUnavailableEvidenceSignedUrl(TENANT, ORDER, CASE, `${PATH}../x.jpg`),
    ).toBeNull();
    expect(await mintCustomerUnavailableEvidenceSignedUrl(TENANT, ORDER, CASE, null)).toBeNull();
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it('returns null when Storage refuses or throws', async () => {
    mocks.createSignedUrl.mockResolvedValueOnce({ data: null, error: { message: 'denied' } });
    expect(await mintCustomerUnavailableEvidenceSignedUrl(TENANT, ORDER, CASE, PATH)).toBeNull();
    mocks.createSignedUrl.mockRejectedValueOnce(new Error('boom'));
    expect(await mintCustomerUnavailableEvidenceSignedUrl(TENANT, ORDER, CASE, PATH)).toBeNull();
  });
});
