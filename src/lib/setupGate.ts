import { createHash, timingSafeEqual } from 'crypto';

const INSECURE_DEFAULT_TOKENS = new Set([
  'change_me',
  'changeme',
  'setup_token',
  'default',
  'secret',
  'admin',
  'password',
  '12345678',
  'setup',
]);

export function setupEnvAllowed(): boolean {
  const token = process.env.SETUP_TOKEN;
  return (
    process.env.NODE_ENV !== 'production' &&
    !process.env.VERCEL &&
    Boolean(token) &&
    !INSECURE_DEFAULT_TOKENS.has(String(token).toLowerCase().trim())
  );
}

export function verifySetupToken(provided: string): boolean {
  const expected = process.env.SETUP_TOKEN;
  if (!expected || !provided) return false;
  if (INSECURE_DEFAULT_TOKENS.has(expected.toLowerCase().trim())) return false;
  if (INSECURE_DEFAULT_TOKENS.has(provided.toLowerCase().trim())) return false;

  const a = createHash('sha256').update(provided).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}
