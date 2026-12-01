import { configDefaults, defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import path from 'path';

// Pure logic / server-side suites do not need a DOM. Keeping them out of jsdom
// avoids building a browser window for every file (the dominant unit-test cost).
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
  'src/tests/unit/rider',
  'src/tests/unit/electron',
  'src/tests/unit/design',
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
  '**/.superpowers/**',
];

const nodeInclude = [
  ...NODE_TEST_DIRS.map((dir) => `${dir}/**/*.test.{ts,tsx}`),
  'src/lib/**/*.test.{ts,tsx}',
];

const nodeExclude = [
  ...NODE_TEST_DIRS.map((dir) => `${dir}/**`),
  'src/lib/**',
];

export default defineConfig({
  plugins: [react()],
  test: {
    globals: true,
    clearMocks: true,
    env: {
      VITEST_SKIP_DOTENV: '1',
    },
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
