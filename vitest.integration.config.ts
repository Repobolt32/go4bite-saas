import { configDefaults, defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import path from 'path';

export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'node',
    fileParallelism: false,
    setupFiles: ['./src/tests/setup.ts'],
    globals: true,
    clearMocks: true,
    include: ['src/tests/integration/**/*'],
    exclude: [
      ...configDefaults.exclude,
      '**/*-helpers.ts',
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
