import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';

const configSource = readFileSync(path.join(process.cwd(), 'next.config.ts'), 'utf-8');

function directive(src: string, name: string): string {
  const match = src.match(new RegExp(`["\`]${name} ([^"\`]+)["\`]`));
  if (!match) throw new Error(`Directive "${name}" not found in next.config.ts`);
  return match[1];
}

// Main (customer-facing) rule only — everything before the relaxed rider override.
const mainRule = configSource.split("source: '/rider/:path*'")[0];

describe('main CSP allows Razorpay checkout (regression guard)', () => {
  it('allows the checkout SDK in script-src', () => {
    expect(directive(mainRule, 'script-src')).toContain('https://checkout.razorpay.com');
  });

  it('allows the payment modal origins in frame-src', () => {
    const frameSrc = directive(mainRule, 'frame-src');
    expect(frameSrc).toContain('https://api.razorpay.com');
    expect(frameSrc).toContain('https://checkout.razorpay.com');
  });

  it('allows SDK telemetry in connect-src', () => {
    expect(directive(mainRule, 'connect-src')).toContain('https://lumberjack.razorpay.com');
  });

  it('does not weaken frame-ancestors', () => {
    expect(directive(mainRule, 'frame-ancestors')).toBe("'none'");
  });
});

describe('rider CSP allows web push registration', () => {
  const riderRule = configSource.split("source: '/rider/:path*'")[1] ?? '';
  it('allows the FCM push endpoint in rider connect-src', () => {
    expect(directive(riderRule, 'connect-src')).toContain('https://fcm.googleapis.com');
  });
});

