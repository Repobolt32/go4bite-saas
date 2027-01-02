import { configDefaults, defineConfig } from 'vitest/config';
import path from 'path';

/**
 * DB-heavy unit suites that spin up embedded Postgres and replay every
 * migration. Kept out of `npm test` so the everyday unit run stays fast; run
 * with `npm run test:db` (CI quality job does this too).
 */
export default defineConfig({
  test: {
    environment: 'node',
    fileParallelism: false,
    setupFiles: ['./src/tests/setup.node.ts'],
    globals: true,
    clearMocks: true,
    include: [
      'src/tests/unit/migrations/bootstrapReplay.test.ts',
      'src/tests/unit/migrations/orderFriendlyId.test.ts',
      'src/tests/unit/migrations/customerUnavailableWait.test.ts',
      'src/tests/unit/migrations/customerUnavailableEvidence.test.ts',
      'src/tests/unit/migrations/automaticBatchAcceptance.test.ts',
      'src/tests/unit/migrations/perParcelBatchLifecycle.test.ts',
      'src/tests/unit/migrations/batchingSwitch.test.ts',
      'src/tests/unit/migrations/penaltyCarryForward.test.ts',
      'src/tests/unit/migrations/dishRatingsTenancy.test.ts',
      'src/tests/unit/migrations/visitingCardAddress.test.ts',
    ],
    exclude: [...configDefaults.exclude, '**/.worktrees/**', '**/release/**'],
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
});
