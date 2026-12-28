import { configDefaults, defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import dotenv from 'dotenv';
import path from 'path';
import { assertIntegrationEnv } from './src/tests/integration/support/env';
import { assertTestEnv } from './scripts/test-env-contract.mjs';

// Integration suites run against a real (throwaway) Supabase. Load .env here
// and fail at config load when required values are missing or placeholders —
// a skip is not a pass.
dotenv.config();
assertIntegrationEnv();
assertTestEnv('integration');

export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'node',
    fileParallelism: false,
    setupFiles: ['./src/tests/setup.node.ts'],
    globals: true,
    clearMocks: true,
    testTimeout: 30_000,
    hookTimeout: 30_000,
    include: ['src/tests/integration/**/*.test.ts'],
    exclude: [
      ...configDefaults.exclude,
      '**/*-helpers.ts',
      '**/support/**',
      '**/src/tests/e2e/**',
      '**/src/tests/unit/**',
      'tests/**',
      '.chrome-profile/**',
      '.chrome-profile-headful/**'
    ],
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
});
