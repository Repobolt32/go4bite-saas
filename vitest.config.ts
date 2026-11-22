import { configDefaults, defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import path from 'path';

// Pure logic / server-side suites do not need a DOM. jsdom creation per test
// file is the dominant unit-test cost, so only rendering tests pay for it.
const NODE_TEST_DIRS = [
  'src/tests/unit/actions',
  'src/tests/unit/lib',
  'src/tests/unit/migrations',
  'src/tests/unit/security',
  'src/tests/unit/api',
  'src/tests/unit/config',
  'src/tests/unit/printer',
  'src/tests/unit/types',
  'src/tests/unit/redirect',
  'src/tests/unit/design',
  'src/tests/unit/scripts',
];

const sharedExclude = [
  ...configDefaults.exclude,
  '**/src/tests/e2e/**',
  '**/src/tests/integration/**',
  'tests/**',
  '.chrome-profile/**',
  '.chrome-profile-headful/**',
  '**/.worktrees/**',
  '**/release/**',
  '**/.next*/**',
];

const nodeInclude = [
  ...NODE_TEST_DIRS.map((dir) => `${dir}/**/*.test.{ts,tsx,mjs}`),
  'src/tests/unit/*.test.ts',
  'src/lib/**/*.test.{ts,tsx}',
];

const nodeExclude = [
  ...NODE_TEST_DIRS.map((dir) => `${dir}/**`),
  'src/tests/unit/*.test.ts',
  'src/lib/**',
];

export default defineConfig({
  plugins: [react()],
  test: {
    globals: true,
    clearMocks: true,
    exclude: sharedExclude,
    projects: [
      {
        extends: true,
        test: {
          name: 'node',
          environment: 'node',
          setupFiles: ['./src/tests/setup.node.ts'],
          include: nodeInclude,
        },
      },
      {
        extends: true,
        test: {
          name: 'jsdom',
          environment: 'jsdom',
          setupFiles: ['./src/tests/setup.ts'],
          exclude: [...sharedExclude, ...nodeExclude],
        },
      },
    ],
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
});
