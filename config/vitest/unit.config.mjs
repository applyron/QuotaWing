import { defineConfig } from 'vitest/config';
import path from 'path';

export default defineConfig({
  resolve: {
    alias: {
      '@': path.resolve(process.cwd(), './src'),
      // Importing the real Electron entry point downloads its runtime on a clean install.
      electron: path.resolve(process.cwd(), './src/mocks/empty.ts'),
      // Mock native modules that fail to load in test environment
      '@napi-rs/keyring': path.resolve(process.cwd(), './src/mocks/empty.ts'),
      'better-sqlite3': path.resolve(process.cwd(), './src/mocks/empty.ts'),
    },
  },
  test: {
    globals: true,
    environment: 'node',
    include: ['src/tests/unit/**/*.test.ts', 'src/tests/unit/**/*.test.tsx'],
    setupFiles: ['src/tests/test-home-setup.ts', 'src/tests/unit/setup.ts'],
    maxWorkers: 4,
    testTimeout: 10000,
  },
});
