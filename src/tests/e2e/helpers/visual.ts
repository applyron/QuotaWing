import { expect, type Page } from '@playwright/test';

type AppRoute = '/' | '/accounts' | '/settings';

export async function prepareVisualRoute(window: Page, route: AppRoute) {
  await window.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'light' });
  await window.locator(`nav.app-nav a[href="${route}"]`).click();
  const testId =
    route === '/' ? 'dashboard-page' : route === '/accounts' ? 'accounts-page' : 'settings-page';
  await expect(window.getByTestId(testId)).toBeVisible();
  await window.evaluate(() => {
    globalThis.scrollTo({ top: 0, left: 0 });
    document.documentElement.scrollTo({ top: 0, left: 0 });
    document.body.scrollTo({ top: 0, left: 0 });
    document.querySelector('main')?.scrollTo({ top: 0, left: 0 });
  });
  await window.evaluate(() => document.fonts.ready);
  const notifications = window.locator('[toast-close]');
  await notifications.evaluateAll((buttons) =>
    buttons.forEach((button) => (button as HTMLButtonElement).click()),
  );
  await expect(notifications).toHaveCount(0);
}
