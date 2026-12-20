import { defineConfig, devices } from '@playwright/test';
import path from 'node:path';

/**
 * See https://playwright.dev/docs/test-configuration.
 */
export default defineConfig({
  testDir: path.resolve(process.cwd(), 'src/tests/e2e'),
  outputDir: process.env.QUOTAWING_TEST_ARTIFACT_DIR
    ? path.join(process.env.QUOTAWING_TEST_ARTIFACT_DIR, 'results')
    : undefined,
  timeout: process.env.CI ? 120_000 : 60_000,
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: 1,
  reporter: 'html',
  use: {
    trace: 'on-first-retry',
  },

  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
});
