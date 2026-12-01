import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createHash } from 'crypto';
import { checkBreachedPassword } from '@/lib/breachedPassword';

describe('breachedPassword', () => {
  const originalEnv = process.env.PASSWORD_BREACH_CHECK;

  beforeEach(() => {
    delete process.env.PASSWORD_BREACH_CHECK;
    vi.restoreAllMocks();
  });

  afterEach(() => {
    if (originalEnv !== undefined) {
      process.env.PASSWORD_BREACH_CHECK = originalEnv;
    } else {
      delete process.env.PASSWORD_BREACH_CHECK;
    }
  });

  it('returns safe immediately when PASSWORD_BREACH_CHECK=off without network fetch', async () => {
    process.env.PASSWORD_BREACH_CHECK = 'off';
    const mockFetch = vi.fn();
    vi.stubGlobal('fetch', mockFetch);

    const result = await checkBreachedPassword('password1234');
    expect(result).toBe('safe');
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('calls k-anonymity HIBP range API with SHA-1 prefix and proper headers, returning breached when suffix count > 0', async () => {
    const testPass = 'Password123!';
    const fullHash = createHash('sha1').update(testPass).digest('hex').toUpperCase();
    const expectedPrefix = fullHash.slice(0, 5);
    const expectedSuffix = fullHash.slice(5);

    const mockResponseText = [
      '0018A45C4D790731E497B92629C9176D3CE:404',
      `${expectedSuffix}:125`,
      'FFFFF45C4D790731E497B92629C9176D3CE:1',
    ].join('\r\n');

    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => mockResponseText,
    });
    vi.stubGlobal('fetch', mockFetch);

    const result = await checkBreachedPassword(testPass);
    expect(result).toBe('breached');

    expect(mockFetch).toHaveBeenCalledTimes(1);
    const [url, options] = mockFetch.mock.calls[0];
    expect(url).toBe(`https://api.pwnedpasswords.com/range/${expectedPrefix}`);
    expect(options.headers).toEqual({
      'Add-Padding': 'true',
      'User-Agent': 'resto-password-policy',
    });
    // Never leak password in URL or body
    expect(url.includes(testPass)).toBe(false);
    expect(options.body).toBeUndefined();
  });

  it('returns safe when suffix is not present in response or count is 0', async () => {
    const mockResponseText = [
      '0018A45C4D790731E497B92629C9176D3CE:404',
      '11111111111111111111111111111111111:0',
    ].join('\n');

    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => mockResponseText,
    });
    vi.stubGlobal('fetch', mockFetch);

    const result = await checkBreachedPassword('MyVeryUniqueSecurePass2026!');
    expect(result).toBe('safe');
  });

  it('returns safe if matching suffix has count 0 (padding record)', async () => {
    const testPass = 'Password123!';
    const fullHash = createHash('sha1').update(testPass).digest('hex').toUpperCase();
    const expectedSuffix = fullHash.slice(5);

    const mockResponseText = `${expectedSuffix}:0`;
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => mockResponseText,
    });
    vi.stubGlobal('fetch', mockFetch);

    const result = await checkBreachedPassword(testPass);
    expect(result).toBe('safe');
  });

  it('returns unavailable when upstream returns non-200 status', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 503,
      text: async () => 'Service Unavailable',
    });
    vi.stubGlobal('fetch', mockFetch);

    const result = await checkBreachedPassword('Password123!');
    expect(result).toBe('unavailable');
  });

  it('returns unavailable when fetch rejects or times out', async () => {
    const mockFetch = vi.fn().mockRejectedValue(new Error('Fetch timeout'));
    vi.stubGlobal('fetch', mockFetch);

    const result = await checkBreachedPassword('Password123!');
    expect(result).toBe('unavailable');
  });
});

