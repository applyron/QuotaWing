import { writeFile } from 'node:fs/promises';
import { assertNoBlockingAxeViolations } from './helpers/accessibility';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import {
  closeElectronApp,
  launchPackagedElectronApp,
  waitForPackagedFirstWindow,
} from './helpers/electron';

type AppLanguage = 'en' | 'tr';
type AppRoute = '/' | '/accounts' | '/settings';

const routes: Array<[AppRoute, string]> = [
  ['/', 'dashboard-page'],
  ['/accounts', 'accounts-page'],
  ['/settings', 'settings-page'],
];

async function setWindowSize(app: ElectronApplication, width: number, height: number) {
  await app.evaluate(
    ({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0]?.setSize(size.width, size.height),
    { width, height },
  );
}

async function setLanguage(page: Page, language: AppLanguage) {
  await page.evaluate((value) => localStorage.setItem('lang', value), language);
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('lang', language);
  await expect(page.locator('nav.app-nav')).toBeVisible();
}

async function navigate(page: Page, route: AppRoute, testId: string) {
  await page.locator(`nav.app-nav a[href="${route}"]`).click();
  await expect(page.getByTestId(testId)).toBeVisible();
}

for (const language of ['tr', 'en'] as const) {
  test.describe(`${language} accessibility acceptance`, () => {
    test.describe.configure({ mode: 'serial' });
    let electronApp: ElectronApplication;
    let page: Page;

    test.beforeAll(async () => {
      electronApp = await launchPackagedElectronApp();
      page = await waitForPackagedFirstWindow(electronApp);
      await setLanguage(page, language);
    });

    test.afterAll(async () => closeElectronApp(electronApp));

    test('keeps critical toast text readable in light and dark themes', async ({}, testInfo) => {
      const description =
        language === 'tr'
          ? 'Codex 7 ve Codex 11 için yeniden giriş yapın.'
          : 'Sign in again to use Codex 7 and Codex 11.';
      try {
        for (const theme of ['light', 'dark'] as const) {
          // Simulate a new login incident for each independent palette check.
          await page.evaluate((value) => {
            localStorage.removeItem('quotawing.notificationHistory');
            localStorage.setItem('theme', value);
          }, theme);
          await page.reload();
          await expect(page.locator('html')).toHaveClass(new RegExp(`\\b${theme}\\b`));
          const toast = page.getByRole('listitem').filter({ hasText: description });
          await expect(toast.getByText(description, { exact: true })).toBeVisible();
          const close = toast.getByRole('button', { name: language === 'tr' ? 'Kapat' : 'Close' });
          await close.focus();
          await expect(close).toBeFocused();
          expect(await close.evaluate((element) => getComputedStyle(element).color)).toBe(
            await toast.evaluate((element) => getComputedStyle(element).color),
          );
          await toast.screenshot({ path: testInfo.outputPath(`critical-toast-${theme}.png`) });
          await assertNoBlockingAxeViolations(page, 'li.destructive');
          await close.click();
          await expect(toast).toBeHidden();
        }
      } finally {
        await page.evaluate(() => localStorage.setItem('theme', 'light'));
        await page.reload();
      }
    });

    test('passes the WCAG blocking policy at both supported window sizes', async () => {
      test.setTimeout(180_000);
      for (const [width, height] of [
        [1200, 800],
        [820, 640],
      ] as const) {
        await setWindowSize(electronApp, width, height);
        for (const [route, testId] of routes) {
          await navigate(page, route, testId);
          await expect
            .poll(() =>
              page.evaluate(
                () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
              ),
            )
            .toBe(true);
          await assertNoBlockingAxeViolations(page);
          if (route === '/') {
            await expect(page.getByTestId('dashboard-active-account')).toBeInViewport({ ratio: 1 });
            await expect(page.getByTestId('account-recommendation')).toBeInViewport({ ratio: 1 });
            const issues = page.getByTestId('dashboard-page').locator('aside');
            await expect(issues.getByRole('link')).toHaveCount(2);
            for (const issue of await issues.getByRole('link').all())
              await expect(issue).toBeInViewport();
            const details = page.getByTestId('dashboard-service-health');
            const summary = details.locator('summary');
            await summary.focus();
            await page.keyboard.press('Enter');
            await expect(details.getByTestId('service-health-security')).toBeVisible();
            await assertNoBlockingAxeViolations(page, '[data-testid="dashboard-service-health"]');
            await page.keyboard.press('Enter');
            await expect(details.getByTestId('service-health-security')).toBeHidden();
          }
        }
      }
    });

    test('keeps removal confirmation keyboard-accessible in light and dark themes', async ({}, testInfo) => {
      await setWindowSize(electronApp, 820, 640);
      await page.emulateMedia({ reducedMotion: 'reduce' });
      for (const theme of ['light', 'dark'] as const) {
        await page.evaluate((value) => localStorage.setItem('theme', value), theme);
        await page.reload();
        await navigate(page, '/settings', 'settings-page');
        for (const close of await page.locator('[toast-close]').all()) await close.click();
        await expect(page.locator('[data-state="open"][role="status"]')).toHaveCount(0);
        await page
          .getByRole('tab', { name: language === 'tr' ? 'Kaldırma' : 'Removal', exact: true })
          .click();
        const removal = page.getByTestId('removal-settings');
        const choices = removal.getByRole('radio');
        await expect(choices.last()).toBeEnabled();
        await choices.last().focus();
        await page.keyboard.press('Enter');
        await expect(choices.last()).toBeChecked();
        const action = removal.getByRole('button', {
          name: language === 'tr' ? 'Kaldırmaya hazırla' : 'Prepare for removal',
          exact: true,
        });
        await expect(action).toBeDisabled();
        const confirmation = removal.getByRole('textbox');
        await confirmation.fill(language === 'tr' ? 'TÜM VERİLERİ SİL' : 'DELETE ALL DATA');
        await expect(action).toBeEnabled();
        await action.focus();
        await expect(action).toBeFocused();
        await action.scrollIntoViewIfNeeded();
        await action.evaluate((button) => button.scrollIntoView({ block: 'center' }));
        await action.click({ trial: true });
        await expect(action).toBeInViewport();
        await assertNoBlockingAxeViolations(page);
        await page.screenshot({ path: testInfo.outputPath(`removal-${theme}.png`) });
        await choices.first().click();
        await expect(removal.getByRole('textbox')).toHaveCount(0);
      }
      await page.evaluate(() => localStorage.setItem('theme', 'light'));
      await page.reload();
    });

    test('keeps quota, resets and account actions accessible without overlap', async ({}, testInfo) => {
      test.setTimeout(120_000);
      try {
        for (const theme of ['light', 'dark']) {
          await page.evaluate((value) => localStorage.setItem('theme', value), theme);
          await page.reload();
          await navigate(page, '/accounts', 'accounts-page');
          await expect(page.locator('html')).toHaveClass(new RegExp(theme));
          for (const close of await page.locator('[toast-close]').all()) await close.click();
          await expect(page.locator('[data-state="open"][role="status"]')).toHaveCount(0);
          for (const [width, height, zoom] of [
            [1200, 800, 1],
            [820, 640, 1],
            [820, 640, 2],
          ]) {
            await setWindowSize(electronApp, width, height);
            await electronApp.evaluate(
              ({ BrowserWindow }, factor) =>
                BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(factor),
              zoom,
            );
            await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(width / zoom);
            const table = page.getByTestId('codex-account-table');
            const row = table.locator('[data-account-ref="fixture-record-02"]');
            await expect(row.getByTestId('reset-count').locator('strong')).toHaveText('2');
            await expect(table.locator('[data-account-ref="fixture-record-03"] strong')).toHaveText(
              '0',
            );
            await expect(
              table.locator('[data-account-ref="fixture-record-07"] strong'),
            ).toContainText('—');
            await expect(row.locator('[data-quota-state="current"]')).toHaveCount(2);
            await expect
              .poll(() =>
                table.evaluate((el) => {
                  const bounds = el.getBoundingClientRect();
                  return (
                    Array.from(el.querySelectorAll('tbody tr')).every((tr) => {
                      const time = tr.querySelector('.account-date')!;
                      const rect = time.getBoundingClientRect();
                      const button = tr
                        .querySelector('.account-buttons button')!
                        .getBoundingClientRect();
                      return (
                        time.scrollWidth <= time.clientWidth &&
                        button.left >= bounds.left &&
                        button.right <= bounds.right &&
                        (rect.bottom <= button.top ||
                          rect.top >= button.bottom ||
                          rect.right <= button.left)
                      );
                    }) && bounds.right <= document.documentElement.clientWidth
                  );
                }),
              )
              .toBe(true);
            const checkbox = row.getByRole('checkbox');
            await checkbox.focus();
            await page.keyboard.press('Space');
            await expect(checkbox).toBeChecked();
            await expect(page.getByRole('dialog')).toHaveCount(0);
            await page.keyboard.press('Space');
            await expect(checkbox).not.toBeChecked();
            const before = await table.evaluate((el) => el.clientWidth);
            await row.focus();
            await page.keyboard.press('Enter');
            const dialog = page.getByTestId('account-details-drawer');
            await expect(dialog).toBeVisible();
            await expect(dialog.getByTestId('reset-count').locator('strong')).toHaveText('2');
            expect(await table.evaluate((el) => el.clientWidth)).toBeGreaterThanOrEqual(before);
            await page.keyboard.press('Escape');
            await expect(row).toBeFocused();
            await row.evaluate((el) => el.scrollIntoView({ block: 'center' }));
            const activate = row.getByRole('button', { name: /^(Activate|Etkinleştir): Codex 2/ });
            await activate.click({ trial: true });
            await expect(activate).toBeInViewport();
            // Electron captures the complete window even when the CSS viewport is zoomed.
            const image = await electronApp.evaluate(async ({ BrowserWindow }) => {
              const window = BrowserWindow.getAllWindows()[0];
              return (await window.webContents.capturePage()).toPNG().toString('base64');
            });
            await writeFile(
              testInfo.outputPath(`accounts-${theme}-${width}-${zoom}.png`),
              Buffer.from(image, 'base64'),
            );
          }
        }
      } finally {
        await electronApp.evaluate(({ BrowserWindow }) =>
          BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1),
        );
        await page.evaluate(() => localStorage.setItem('theme', 'light'));
        await page.reload();
      }
    });

    test('keeps primary tasks reachable at 200 percent zoom', async () => {
      await setWindowSize(electronApp, 820, 640);
      await electronApp.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0]?.webContents.setZoomFactor(2),
      );
      try {
        for (const [route, testId] of routes) {
          await navigate(page, route, testId);
          await expect(page.getByTestId(testId)).toBeVisible();
          await expect
            .poll(() =>
              page.evaluate(
                () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
              ),
            )
            .toBe(true);
        }
      } finally {
        await electronApp.evaluate(({ BrowserWindow }) =>
          BrowserWindow.getAllWindows()[0]?.webContents.setZoomFactor(1),
        );
      }
    });

    test('keeps names and addresses out of the privacy accessibility tree', async () => {
      await navigate(page, '/accounts', 'accounts-page');
      const body = page.locator('body');
      await expect(page.getByTestId('codex-account-table')).toBeVisible();
      const identifiers = /Ana Operasyon|Codex 2|Ekip 3|operator\d+@|Workspace 3/;
      expect(await body.ariaSnapshot()).toMatch(identifiers);
      await page.keyboard.press('Control+Shift+F9');
      const masked = page.getByTestId('private-panel');
      await expect(masked).toBeVisible();
      try {
        const tree = await body.ariaSnapshot();
        expect(tree).toMatch(language === 'tr' ? /Hesap 01/ : /Account 01/);
        expect(tree).not.toMatch(identifiers);
        await assertNoBlockingAxeViolations(page);
      } finally {
        const reveal = masked.getByRole('button');
        await reveal.focus();
        await page.keyboard.press('Enter');
        await expect(masked).toBeHidden();
      }
    });

    test('supports keyboard navigation and returns focus after dialogs', async () => {
      await setWindowSize(electronApp, 820, 640);
      const accountsLink = page.locator('nav.app-nav a[href="/accounts"]');
      await accountsLink.focus();
      await expect(accountsLink).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('accounts-page')).toBeVisible();

      const firstRow = page.getByTestId('codex-account-table').locator('tbody tr').first();
      await firstRow.focus();
      await page.keyboard.press('Enter');
      const detailsDialog = page.getByRole('dialog');
      await expect(detailsDialog).toBeVisible();
      await expect
        .poll(() => detailsDialog.evaluate((dialog) => dialog.contains(document.activeElement)))
        .toBe(true);
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect(firstRow).toBeFocused();

      await page.keyboard.press('Control+K');
      const palette = page.locator('[data-command-palette]');
      await expect(palette).toBeVisible();
      await palette.getByRole('textbox').fill(language === 'tr' ? 'Ayarlar' : 'Settings');
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('settings-page')).toBeVisible();

      const tabs = page.getByRole('tab');
      await tabs.first().focus();
      await page.keyboard.press('ArrowDown');
      await expect(tabs.nth(1)).toBeFocused();
      await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true');
    });
  });
}
