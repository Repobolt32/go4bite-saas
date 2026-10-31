import { hkdfSync } from 'node:crypto';
import { SignJWT } from 'jose';
import type { Page } from '@playwright/test';

const JWT_ISSUER = 'go4bite';
const CUSTOMER_AUDIENCE = 'go4bite:customer';

/**
 * E2E customer session minted with the same role-scoped contract as
 * src/lib/auth.ts:signCustomerSession. Kept as a test helper so Playwright
 * specs do not import the server-only next/headers module.
 */
export async function signCustomerSession(
  phone: string,
  orderIds: string[],
  phoneVerified = false
): Promise<string> {
  const secret = process.env.JWT_SECRET;
  if (!secret) throw new Error('JWT_SECRET is required to sign an E2E customer session');

  const encoder = new TextEncoder();
  const key = new Uint8Array(
    hkdfSync(
      'sha256',
      encoder.encode(secret),
      encoder.encode('go4bite-jwt-v2'),
      encoder.encode('go4bite:customer'),
      32
    )
  );

  return new SignJWT({ phone, orderIds, role: 'customer', phone_verified: phoneVerified })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer(JWT_ISSUER)
    .setAudience(CUSTOMER_AUDIENCE)
    .setExpirationTime('7d')
    .sign(key);
}

export async function setCustomerSession(
  page: Page,
  phone: string,
  orderIds: string[],
  baseURL = 'http://localhost:3000'
): Promise<void> {
  await page.context().addCookies([
    {
      name: 'customer_session',
      value: await signCustomerSession(phone, orderIds),
      url: baseURL,
    },
  ]);
}
