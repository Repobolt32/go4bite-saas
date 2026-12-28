import { defineConfig, devices } from '@playwright/test';
import dotenv from 'dotenv';
import path from 'path';
import { assertTestEnv } from './scripts/test-env-contract.mjs';

/**
 * Read environment variables from file.
 * https://github.com/motdotla/dotenv
 *
 * Precedence (T-026): `.env` first = shared infra (Supabase project, keys).
 * `.env.e2e` second = E2E-only extras (branding override, admin password,
 * Razorpay test keys, E2E gates). dotenv never overrides a key that is already
 * set, so shared keys intentionally resolve to `.env`; do not duplicate them in
 * `.env.e2e`.
 */
dotenv.config({ path: path.resolve(__dirname, '.env') });
dotenv.config({ path: path.resolve(__dirname, '.env.e2e') });
assertTestEnv('e2e');

/**
 * See https://playwright.dev/docs/test-configuration.
 */
export default defineConfig({
  testDir: './tests',
  /* Run tests in files in parallel */
  fullyParallel: true,
  /* Fail the build on CI if you accidentally left test.only in the source code. */
  forbidOnly: !!process.env.CI,
  /* Retry on CI only */
  retries: process.env.CI ? 2 : 0,
  /* Opt out of parallel tests on CI. */
  workers: process.env.CI ? 1 : undefined,
  /* Timeout for each test in milliseconds */
  timeout: 60000,
  /* Reporter to use. See https://playwright.dev/docs/test-reporters */
  reporter: 'list',
  /* Seed a minimal menu when the target database has none (fresh clones) */
  globalSetup: path.resolve(__dirname, 'src/tests/e2e/global-setup.ts'),

  /* Shared settings for all the projects below. See https://playwright.dev/docs/api/class-testoptions. */
  use: {
    /* Base URL to use in actions like `await page.goto('/')`. */
    baseURL: 'http://localhost:3000',

    /* Timeout for each action in milliseconds */
    actionTimeout: 15000,

    /* Collect trace when retrying the failed test. See https://playwright.dev/docs/trace-viewer */
    trace: 'on-first-retry',
    
    /* Take screenshot on failure */
    screenshot: 'only-on-failure',
  },

  /* Configure projects for major browsers */
  projects: [
    {
      name: 'chromium',
      testDir: './tests',
      dependencies: ['e2e-serial-global'],
      use: { ...devices['Desktop Chrome'] },
    },
    {
      name: 'e2e-src',
      testDir: './src/tests/e2e',
      // Specs that mutate shared global DB rows live in 'e2e-serial-global'
      // (workers:1) — running them here races other workers' checkouts.
      testIgnore: [
        'failure-path-sweep.spec.ts',
        'offer-scenarios.spec.ts',
        'discount-offer.spec.ts',
        'checkout-fee-display.spec.ts',
        'acceptance-settings-delivery.spec.ts',
      ],
      // Run global-state mutators alone first; by the time this project
      // starts, their try/finally restores have already run.
      dependencies: ['e2e-serial-global'],
      use: { ...devices['Desktop Chrome'] },
    },
    {
      // Mutates global state (app_settings.delivery_enabled, menu price,
      // active-offer unique index). workers:1 isolates those windows from
      // the parallel 'e2e-src' project.
      name: 'e2e-serial-global',
      testDir: './src/tests/e2e',
      testMatch: [
        'failure-path-sweep.spec.ts',
        'offer-scenarios.spec.ts',
        'discount-offer.spec.ts',
        'checkout-fee-display.spec.ts',
        'acceptance-settings-delivery.spec.ts',
      ],
      fullyParallel: false,
      workers: 1,
      use: { ...devices['Desktop Chrome'] },
    },
  ],

  /* Run your local dev server before starting the tests */
  webServer: [
    {
      command: 'npm run dev -- -p 3000',
      url: 'http://localhost:3000',
      timeout: 120 * 1000,
      reuseExistingServer: true,
      env: {
        E2E_MODE: 'true',
        E2E_ALLOWED: 'true', // BUG-009: dedicated bypass gate required by proxy.ts
        E2E_VERIFICATION_SECRET: process.env.E2E_VERIFICATION_SECRET || '',
        ADMIN_PASSWORD: process.env.ADMIN_PASSWORD || '',
        JWT_SECRET: process.env.JWT_SECRET || '',
        GOOGLE_MAPS_API_KEY: process.env.GOOGLE_MAPS_API_KEY || '',
        // COD defaults off in production; E2E exercises the COD flows.
        NEXT_PUBLIC_ENABLE_COD: 'true',
        NEXT_PUBLIC_RESTO_APP_URL: 'http://localhost:3000',
      },
      stdout: 'pipe',
      stderr: 'pipe',
    },
    {
      // T-033: keyless distance-service server for failure-path-sweep-14.
      // GOOGLE_MAPS_API_KEY='' wins over the .env files (Next never overrides
      // an already-defined process env var, including an empty string).
      command: 'npm run dev -- -p 3001',
      url: 'http://localhost:3001',
      timeout: 120 * 1000,
      reuseExistingServer: true,
      env: {
        E2E_MODE: 'true',
        E2E_ALLOWED: 'true',
        E2E_VERIFICATION_SECRET: process.env.E2E_VERIFICATION_SECRET || '',
        ADMIN_PASSWORD: process.env.ADMIN_PASSWORD || '',
        JWT_SECRET: process.env.JWT_SECRET || '',
        GOOGLE_MAPS_API_KEY: '',
        NEXT_DIST_DIR: '.next-keyless',
        NEXT_PUBLIC_ENABLE_COD: 'true',
      },
      stdout: 'pipe',
      stderr: 'pipe',
    },
  ],
});
