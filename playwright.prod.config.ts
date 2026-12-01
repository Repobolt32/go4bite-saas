import { defineConfig, devices } from '@playwright/test';
import baseConfig from './playwright.config';

export default defineConfig({
  ...baseConfig,
  fullyParallel: false,
  workers: 1,
  webServer: {
    command: 'npm run start -- -p 3000',
    url: 'http://localhost:3000',
    timeout: 180 * 1000,
    reuseExistingServer: false,
    env: {
      NODE_ENV: 'production',
      E2E_MODE: 'false',
      E2E_ALLOWED: 'false',
      ADMIN_PASSWORD: process.env.ADMIN_PASSWORD || '',
      JWT_SECRET: process.env.JWT_SECRET || '',
      GOOGLE_MAPS_API_KEY: process.env.GOOGLE_MAPS_API_KEY || '',
      NEXT_PUBLIC_ENABLE_COD: 'true',
    },
    stdout: 'pipe',
    stderr: 'pipe',
  },
  projects: [
    {
      name: 'perf-prod',
      testDir: 'src/tests/e2e',
      testMatch: ['perf-navigation-prod.spec.ts'],
      use: {
        ...devices['Desktop Chrome'],
        baseURL: 'http://localhost:3000',
      },
    },
  ],
});
