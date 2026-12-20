import { defineConfig } from 'vitest/config';
import path from 'node:path';

export default defineConfig({
  resolve: {
    alias: {
      '@': path.resolve(process.cwd(), './src'),
      // Importing the real Electron entry point downloads its runtime on a clean install.
      electron: path.resolve(process.cwd(), './src/mocks/empty.ts'),
    },
  },
  test: {
    environment: 'node',
    include: ['src/tests/contract/**/*.contract.test.ts'],
    setupFiles: ['src/tests/test-home-setup.ts'],
    fileParallelism: false,
    testTimeout: 20_000,
    hookTimeout: 20_000,
  },
});
