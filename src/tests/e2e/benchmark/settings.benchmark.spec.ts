import { expect, test } from '@playwright/test';
import {
  closeElectronApp,
  launchPackagedElectronApp,
  waitForPackagedFirstWindow,
} from '../helpers/electron';
import { attachAndAssertPerformanceMetric } from '../helpers/performance';

test('routes, account filtering and controlled activation stay within budget', async ({}, testInfo) => {
  test.setTimeout(180_000);
  const electronApp = await launchPackagedElectronApp();

  try {
    const page = await waitForPackagedFirstWindow(electronApp);
    await page.waitForLoadState('domcontentloaded');
    const routeSamples: number[] = [];
    for (let sampleIndex = 0; sampleIndex < 20; sampleIndex += 1) {
      const route = sampleIndex % 2 === 0 ? '/settings' : '/';
      const testId = route === '/settings' ? 'settings-page' : 'dashboard-page';
      const startedAt = performance.now();
      await page.locator(`nav.app-nav a[href="${route}"]`).click();
      await expect(page.getByTestId(testId)).toBeVisible();
      routeSamples.push(performance.now() - startedAt);
    }
    await attachAndAssertPerformanceMetric(testInfo, 'routeInteractionMs', routeSamples);

    await page.locator('nav.app-nav a[href="/accounts"]').click();
    const tableRows = page.getByTestId('codex-account-table').locator('tbody tr');
    const search = page.getByLabel(/Codex accounts|Codex hesaplarında/i);
    const accountSamples: number[] = [];
    for (let sampleIndex = 0; sampleIndex < 10; sampleIndex += 1) {
      let startedAt = performance.now();
      await search.fill('operator2');
      await expect(tableRows).toHaveCount(1);
      accountSamples.push(performance.now() - startedAt);
      startedAt = performance.now();
      await search.fill('');
      await expect(tableRows).toHaveCount(11);
      accountSamples.push(performance.now() - startedAt);
    }
    await attachAndAssertPerformanceMetric(testInfo, 'accountInteractionMs', accountSamples);

    const activationSamples: number[] = [];
    for (let sampleIndex = 0; sampleIndex < 10; sampleIndex += 1) {
      const target = sampleIndex % 2 === 0 ? 'Codex 2' : 'Ana Operasyon';
      const startedAt = performance.now();
      await page
        .getByRole('button', { name: new RegExp(`^(Activate|Etkinleştir): ${target}`, 'i') })
        .click();
      await expect(page.getByTestId('active-account-strip')).toContainText(target);
      activationSamples.push(performance.now() - startedAt);
    }
    await attachAndAssertPerformanceMetric(testInfo, 'controlledActivationMs', activationSamples);
  } finally {
    await closeElectronApp(electronApp);
  }
});
