import { defineConfig, devices } from '@playwright/test';
import * as dotenv from 'dotenv';
import path from 'path';

dotenv.config({ path: path.resolve(__dirname, '.env') });

// Temporary config for §1.4: the keyless :3001 server is started manually,
// so no webServer here (a second `next dev` in this dir would hit the lock).
export default defineConfig({
  testDir: './src/tests/e2e',
  fullyParallel: false,
  workers: 1,
  timeout: 90000,
  reporter: 'list',
  use: {
    baseURL: 'http://localhost:3001',
    actionTimeout: 15000,
  },
  projects: [
    {
      name: 'e2e-src',
      testDir: './src/tests/e2e',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
});
