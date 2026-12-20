import { expect, test } from '@playwright/test';
import {
  closeElectronApp,
  launchPackagedElectronApp,
  waitForPackagedFirstWindow,
} from '../helpers/electron';
import { attachAndAssertPerformanceMetric } from '../helpers/performance';

test('cold startup reaches the usable dashboard within its budget', async ({}, testInfo) => {
  test.setTimeout(180_000);
  const samples: number[] = [];

  for (let sampleIndex = 0; sampleIndex < 5; sampleIndex += 1) {
    const startedAt = performance.now();
    const electronApp = await launchPackagedElectronApp();
    try {
      const page = await waitForPackagedFirstWindow(electronApp);
      await page.waitForLoadState('domcontentloaded');
      await expect(page.locator('nav.app-nav')).toBeVisible({ timeout: 15_000 });
      await expect(page.getByTestId('dashboard-service-health')).toBeVisible({ timeout: 15_000 });
      samples.push(performance.now() - startedAt);
    } finally {
      await closeElectronApp(electronApp);
    }
  }

  await attachAndAssertPerformanceMetric(testInfo, 'coldStartupMs', samples);
});
