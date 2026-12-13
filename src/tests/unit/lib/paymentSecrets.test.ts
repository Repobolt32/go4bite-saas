import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  PaymentEncryptionError,
  sealPaymentSecret,
  unsealPaymentSecret,
} from '@/lib/paymentSecrets';

const KEY = Buffer.alloc(32, 7).toString('base64');
const TENANT_A = '11111111-1111-4111-8111-111111111111';
const TENANT_B = '22222222-2222-4222-8222-222222222222';

const saved: Record<string, string | undefined> = {};

beforeEach(() => {
  saved.APP_ENCRYPTION_KEY = process.env.APP_ENCRYPTION_KEY;
  process.env.APP_ENCRYPTION_KEY = KEY;
});

afterEach(() => {
  if (saved.APP_ENCRYPTION_KEY === undefined) delete process.env.APP_ENCRYPTION_KEY;
  else process.env.APP_ENCRYPTION_KEY = saved.APP_ENCRYPTION_KEY;
});

describe('paymentSecrets', () => {
  it('seals a secret into an AES-256-GCM envelope that never contains the plaintext', () => {
    const sealed = sealPaymentSecret(TENANT_A, 'key-secret', 'rzp_secret_value');
    expect(sealed.startsWith('v1.')).toBe(true);
    expect(sealed).not.toContain('rzp_secret_value');
    expect(unsealPaymentSecret(TENANT_A, 'key-secret', sealed)).toBe('rzp_secret_value');
  });

  it('uses a fresh IV so identical plaintexts produce different envelopes', () => {
    const first = sealPaymentSecret(TENANT_A, 'key-secret', 'same-secret');
    const second = sealPaymentSecret(TENANT_A, 'key-secret', 'same-secret');
    expect(first).not.toBe(second);
    expect(unsealPaymentSecret(TENANT_A, 'key-secret', first)).toBe('same-secret');
    expect(unsealPaymentSecret(TENANT_A, 'key-secret', second)).toBe('same-secret');
  });

  it('binds the envelope to its tenant and field', () => {
    const keySecret = sealPaymentSecret(TENANT_A, 'key-secret', 'tenant-a-secret');
    const webhookSecret = sealPaymentSecret(TENANT_A, 'webhook-secret', 'tenant-a-webhook');

    // tenant A's envelope must not open for tenant B or for the other field.
    expect(unsealPaymentSecret(TENANT_B, 'key-secret', keySecret)).toBeNull();
    expect(unsealPaymentSecret(TENANT_A, 'webhook-secret', keySecret)).toBeNull();
    expect(unsealPaymentSecret(TENANT_A, 'key-secret', webhookSecret)).toBeNull();
  });

  it('returns null for tampered, malformed, or empty envelopes', () => {
    const sealed = sealPaymentSecret(TENANT_A, 'key-secret', 'tamper-me');
    const [version, iv, tag, ciphertext] = sealed.split('.');
    const flip = (value: string) => (value[0] === 'A' ? 'B' : 'A') + value.slice(1);

    expect(unsealPaymentSecret(TENANT_A, 'key-secret', `${version}.${iv}.${tag}.${flip(ciphertext)}`)).toBeNull();
    expect(unsealPaymentSecret(TENANT_A, 'key-secret', `${version}.${iv}.${flip(tag)}.${ciphertext}`)).toBeNull();
    expect(unsealPaymentSecret(TENANT_A, 'key-secret', 'not-an-envelope')).toBeNull();
    expect(unsealPaymentSecret(TENANT_A, 'key-secret', null)).toBeNull();
    expect(unsealPaymentSecret(TENANT_A, 'key-secret', '')).toBeNull();
  });

  it('fails closed when APP_ENCRYPTION_KEY is missing', () => {
    const sealed = sealPaymentSecret(TENANT_A, 'key-secret', 'needs-master-key');
    delete process.env.APP_ENCRYPTION_KEY;

    expect(unsealPaymentSecret(TENANT_A, 'key-secret', sealed)).toBeNull();
    expect(() => sealPaymentSecret(TENANT_A, 'key-secret', 'new-secret')).toThrow(PaymentEncryptionError);
    expect(() => sealPaymentSecret(TENANT_A, 'key-secret', 'new-secret')).toThrow(/APP_ENCRYPTION_KEY/);
  });

  it('rejects sealing without a tenant id', () => {
    expect(() => sealPaymentSecret('', 'key-secret', 'value')).toThrow(/tenant/i);
    expect(unsealPaymentSecret('', 'key-secret', 'v1.a.b.c')).toBeNull();
  });
});
