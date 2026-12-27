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
  // Scratch notes / staged external skills (untracked, not part of the app).
  '**/.scratch/**',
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
          // Threads avoid spawning a fresh child process per test file. Tests
          // do not use process.chdir or native addons at module scope.
          pool: 'threads',
          setupFiles: ['./src/tests/setup.node.ts'],
          include: nodeInclude,
          // Replays all 128 migrations against embedded Postgres (~76s). Run it
          // with `npm run test:db` (vitest.db.config.ts) instead.
          exclude: [
            ...sharedExclude,
            'src/tests/unit/migrations/bootstrapReplay.test.ts',
          ],
        },
      },
      {
        extends: true,
        test: {
          name: 'jsdom',
          environment: 'jsdom',
          // vmForks creates the DOM environment once per worker instead of once
          // per file. jsdom setup is the dominant unit-suite cost on Windows.
          pool: 'vmForks',
          setupFiles: ['./src/tests/setup.ts'],
          exclude: [
            ...sharedExclude,
            ...nodeExclude,
            // Replaces window.location wholesale; vm contexts expose
            // non-configurable globals. See the jsdom-forks project.
            'src/tests/unit/hooks/useBackgroundLocation.test.tsx',
          ],
        },
      },
      {
        extends: true,
        test: {
          name: 'jsdom-forks',
          environment: 'jsdom',
          pool: 'forks',
          setupFiles: ['./src/tests/setup.ts'],
          include: ['src/tests/unit/hooks/useBackgroundLocation.test.tsx'],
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
