import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import {
  closeElectronApp,
  launchPackagedElectronApp,
  waitForPackagedFirstWindow,
} from './helpers/electron';

test('native recovery API uses the saved language after a live preference change and real renderer crash', async () => {
  const app = await launchPackagedElectronApp();
  try {
    const page = await waitForPackagedFirstWindow(app);
    await expect(page.locator('nav.app-nav')).toBeVisible();
    const launchHome = await app.evaluate(() => process.env.HOME ?? '');
    expect(path.basename(launchHome)).toMatch(/^quotawing-e2e-home-/);
    const configPath = path.join(launchHome, '.config', 'quotawing', 'gui_config.json');
    // Capture the native API boundary, without requiring interaction with an OS dialog.
    await app.evaluate(({ dialog }) => {
      const state = globalThis as typeof globalThis & { recoveryDialogs: unknown[] };
      state.recoveryDialogs = [];
      Object.defineProperty(dialog, 'showMessageBox', {
        value: async (options: unknown) => {
          state.recoveryDialogs.push(options);
          return { response: 0, checkboxChecked: false };
        },
      });
    });
    const captured = () =>
      app.evaluate(
        () => (globalThis as typeof globalThis & { recoveryDialogs: unknown[] }).recoveryDialogs,
      );
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].webContents.emit('unresponsive'),
    );
    await expect.poll(captured).toEqual([
      expect.objectContaining({
        title: 'Arayüz yanıt vermiyor',
        buttons: ['Bekle', 'Arayüzü Yenile'],
        defaultId: 0,
        cancelId: 0,
      }),
    ]);
    await page.locator('nav.app-nav a[href="/settings"]').click();
    await page.getByRole('combobox', { name: 'Dil', exact: true }).click();
    await page.getByRole('option', { name: 'İngilizce', exact: true }).click();
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await expect.poll(() => JSON.parse(fs.readFileSync(configPath, 'utf8')).language).toBe('en');
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].webContents.emit('unresponsive'),
    );
    await expect.poll(captured).toEqual([
      expect.anything(),
      expect.objectContaining({
        title: 'Interface is not responding',
        buttons: ['Wait', 'Reload Interface'],
        defaultId: 0,
        cancelId: 0,
      }),
    ]);
    await app.evaluate(async ({ BrowserWindow }) => {
      const contents = BrowserWindow.getAllWindows()[0].webContents;
      const gone = new Promise<void>((resolve) =>
        contents.once('render-process-gone', () => resolve()),
      );
      contents.forcefullyCrashRenderer();
      await gone;
    });
    await expect.poll(captured).toEqual([
      expect.anything(),
      expect.anything(),
      expect.objectContaining({
        title: 'Interface closed',
        buttons: ['Reload Interface', 'Close Application'],
        defaultId: 0,
        cancelId: 1,
      }),
    ]);
    // A crashed target loses its original CDP session; inspect the reloaded renderer
    // through Electron's surviving main process, as in the packaged crash acceptance.
    await expect
      .poll(
        () =>
          app.evaluate(async ({ BrowserWindow }) => {
            const window = BrowserWindow.getAllWindows()[0];
            if (!window || window.webContents.isCrashed()) return null;
            return await window.webContents.executeJavaScript(`({
        shell: Boolean(document.querySelector('nav.app-nav')),
        language: document.documentElement.lang
      })`);
          }),
        { timeout: 15_000 },
      )
      .toEqual({ shell: true, language: 'en' });
  } finally {
    await closeElectronApp(app);
  }
});
