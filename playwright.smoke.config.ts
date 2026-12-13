import { defineConfig, devices } from '@playwright/test';
import baseConfig from './playwright.config';

export default defineConfig({
  ...baseConfig,
  fullyParallel: false,
  workers: 1,
  projects: [
    {
      name: 'smoke',
      testDir: '.',
      testIgnore: [
        '**/.worktrees/**',
        '**/node_modules/**',
        '**/.next*/**',
        '**/release/**',
        '**/android/**',
        '**/electron/**',
        '**/test-results/**',
        '**/playwright-report/**',
      ],
      testMatch: [
        'tests/cart-persistence.spec.ts',
        'src/tests/e2e/cod-happy-path.spec.ts',
        'src/tests/e2e/cod-cancel-window.spec.ts',
        'src/tests/e2e/checkout-blocked-order.spec.ts',
        'src/tests/e2e/owner-rider-smoke.spec.ts',
        'src/tests/e2e/platform-provisioning.smoke.spec.ts',
        'src/tests/e2e/razorpay-csp.spec.ts',
      ],
      use: { ...devices['Desktop Chrome'] },
    },
  ],
});
