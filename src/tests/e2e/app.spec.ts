import { assertNoBlockingAxeViolations } from './helpers/accessibility';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import {
  closeElectronApp,
  launchPackagedElectronAppWithOptions,
  waitForPackagedFirstWindow,
} from './helpers/electron';
import { prepareVisualRoute } from './helpers/visual';

type AppRoute = '/' | '/accounts' | '/settings';

async function readActivationStatus(
  app: ElectronApplication,
  request: { accountId: string; transactionId: string },
) {
  return app.evaluate(async ({ BrowserWindow, MessageChannelMain, ipcMain }, input) => {
    const mainWindow = BrowserWindow.getAllWindows()[0];
    if (!mainWindow) throw new Error('activation test window missing');
    const { port1, port2 } = new MessageChannelMain();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await new Promise<unknown>((resolve, reject) => {
        timer = setTimeout(() => reject(new Error('activation status probe timed out')), 10_000);
        port2.on('message', (event) => {
          const data: unknown =
            typeof event.data === 'string' ? JSON.parse(event.data) : event.data;
          if (
            data &&
            typeof data === 'object' &&
            'i' in data &&
            data.i === 'activation-status-probe'
          )
            resolve(data);
        });
        port2.start();
        // Replace the owned transport only at the end of this test.
        ipcMain.emit('start-orpc-server', { ports: [port1], sender: mainWindow.webContents });
        port2.postMessage(
          JSON.stringify({
            i: 'activation-status-probe',
            p: { u: 'orpc://localhost/codex/getCodexActivationStatus', b: { json: input } },
          }),
        );
      });
    } finally {
      if (timer) clearTimeout(timer);
      port1.close();
      port2.close();
    }
  }, request);
}

async function waitForShell(window: Page) {
  await expect(window.locator('nav.app-nav')).toBeVisible({ timeout: 15_000 });
  await expect(window.locator('main')).toBeVisible({ timeout: 15_000 });
}

async function navigate(window: Page, route: AppRoute) {
  await window.locator(`nav.app-nav a[href="${route}"]`).click();
}

test.describe('QuotaWing packaged Codex account app', () => {
  test.describe.configure({ mode: 'serial' });
  let electronApp: ElectronApplication;
  let window: Page;

  async function openFixture() {
    const now = Date.UTC(2026, 6, 20, 12);
    electronApp = await launchPackagedElectronAppWithOptions({
      env: { QUOTAWING_E2E_NOW: String(now) },
    });
    window = await waitForPackagedFirstWindow(electronApp);
    await window.clock.setFixedTime(now);
    // Initialize every quota clock with the same time as the main process.
    await window.reload();
    await waitForShell(window);
  }

  test.beforeAll(openFixture);

  test.afterAll(async () => closeElectronApp(electronApp));

  test('üç rota ve güvenli preload sözleşmesiyle açılır', async () => {
    await expect(window).toHaveTitle('QuotaWing');
    await expect
      .poll(() =>
        window.evaluate(() => ({
          hasServerStart: typeof globalThis.window.electron?.startOrpcServer === 'function',
          hasClientPort: typeof globalThis.window.electron?.getOrpcClientPort === 'function',
          hasCodexLoginEvent: typeof globalThis.window.electron?.onOpenCodexLogin === 'function',
          hasCodexMonitorEvent:
            typeof globalThis.window.electron?.onCodexMonitorUpdate === 'function',
        })),
      )
      .toEqual({
        hasServerStart: true,
        hasClientPort: true,
        hasCodexLoginEvent: true,
        hasCodexMonitorEvent: true,
      });
    expect(
      await window
        .locator('nav.app-nav a')
        .evaluateAll((links) => links.map((link) => link.getAttribute('href'))),
    ).toEqual(['/', '/accounts', '/settings']);

    for (const [route, testId] of [
      ['/', 'dashboard-page'],
      ['/accounts', 'accounts-page'],
      ['/settings', 'settings-page'],
    ] as const) {
      await navigate(window, route);
      await expect(window.getByTestId(testId)).toBeVisible();
    }
  });

  test('12 hesap fixtureını arar, filtreler ve ayrıntısını açar', async () => {
    await navigate(window, '/accounts');
    await expect(window.getByTestId('active-account-strip')).toBeVisible();
    await expect(window.getByTestId('codex-account-table').locator('tbody tr')).toHaveCount(11);

    const search = window.getByLabel(/Codex accounts|Codex hesaplarında/i);
    await search.fill('operator3');
    await expect(window.getByTestId('codex-account-table').locator('tbody tr')).toHaveCount(1);
    await expect(window.getByTestId('account-recommendation')).toContainText('Codex 2');
    await search.fill('');
    await window.getByTestId('codex-account-table').locator('tbody tr').first().click();
    await expect(window.getByTestId('account-details-content')).toBeVisible();
    await window.keyboard.press('Escape');
    await expect(window.getByRole('dialog')).toHaveCount(0);
  });

  test('önceliğe göre hesap önerir ve yalnız onaylanan geçişi uygular', async () => {
    await navigate(window, '/accounts');
    const suggestion = window.getByTestId('account-recommendation');
    const active = window.getByTestId('active-account-strip');
    const row = window.locator('[data-account-ref="fixture-record-02"]');
    await expect(suggestion).toContainText('Codex 2');
    await row.click();
    const details = window.getByTestId('account-details-content');
    await expect(details).toContainText(/Bilinmiyor|Unknown/i);
    await details.getByRole('radio', { name: /Düşük|Low/ }).click();
    await expect(suggestion).toContainText('Ekip 3');
    await details.getByRole('radio', { name: /Normal/ }).click();
    await expect(suggestion).toContainText('Codex 2');
    await window.keyboard.press('Escape');
    await suggestion.getByRole('button').click();
    const dialog = window.getByRole('dialog');
    await expect(dialog).toContainText('Codex 2');
    await dialog.getByRole('button', { name: /İptal|Cancel/ }).click();
    await expect(active).toContainText('Ana Operasyon');
    await suggestion.getByRole('button').click();
    await dialog.getByRole('button', { name: /Bu hesaba geç|Switch account/ }).click();
    await expect(active).toContainText('Codex 2');
    await window.getByRole('button', { name: /^(Activate|Etkinleştir): Ana Operasyon/i }).click();
    await expect(active).toContainText('Ana Operasyon');
  });

  test('kontrol paneli ve hesap listesi aynı etkin hesabı ve öneriyi gösterir', async () => {
    await navigate(window, '/');
    const panel = window.getByTestId('dashboard-active-account');
    const suggestion = window.getByTestId('account-recommendation');
    const schedule = window.getByTestId('reset-schedule');
    await expect(schedule.locator('li')).toHaveCount(5);
    const times = await schedule
      .locator('time')
      .evaluateAll((items) => items.map((item) => item.getAttribute('datetime')));
    expect(times).toEqual([...times].sort());
    await schedule.getByRole('button', { name: 'Haftalık' }).click();
    await expect(schedule.locator('li').first()).toContainText('Haftalık');
    await expect(schedule.locator('li')).not.toContainText(['5 saat']);
    await schedule.getByRole('button', { name: 'Tümü' }).click();
    await expect(panel).toContainText('Ana Operasyon');
    await expect(panel.getByTestId('reset-count').locator('strong')).toHaveText('1');
    await expect(window.getByTestId('dashboard-service-health')).not.toHaveAttribute('open', '');
    await expect(suggestion).toContainText('Codex 2');
    const issues = window.getByTestId('dashboard-page').locator('aside');
    for (const name of ['Codex 4', 'Ekip 9', 'Codex 7', 'Codex 11'])
      await expect(issues).toContainText(name);
    await suggestion.getByRole('button').click();
    const review = window.getByRole('dialog');
    await expect(review).toContainText('Codex 2');
    await expect
      .poll(() => review.evaluate((node) => node.contains(document.activeElement)))
      .toBe(true);
    await window.keyboard.press('Escape');
    await expect(review).toHaveCount(0);
    await expect(suggestion.getByRole('button')).toBeFocused();
    await expect(panel).toContainText('Ana Operasyon');
    await suggestion.getByRole('button').click();
    await window
      .getByRole('dialog')
      .getByRole('button', { name: /Bu hesaba geç|Switch account/ })
      .click();
    await expect(panel).toContainText('Codex 2');
    await expect(suggestion).toContainText('Ana Operasyon');
    await navigate(window, '/accounts');
    await expect(window.getByTestId('active-account-strip')).toContainText('Codex 2');
    await expect(suggestion).toContainText('Ana Operasyon');
    await window.getByRole('button', { name: /^(Activate|Etkinleştir): Ana Operasyon/i }).click();
    await expect(window.getByTestId('active-account-strip')).toContainText('Ana Operasyon');
  });

  test('komut paletinden Ayarlar rotasına gider', async () => {
    await navigate(window, '/accounts');
    const search = window.getByLabel(/Codex accounts|Codex hesaplarında/i);
    await search.focus();
    await window.keyboard.press('Control+K');
    const palette = window.locator('[data-command-palette]');
    await expect(palette).toBeVisible();
    const label =
      (await window.locator('html').getAttribute('lang')) === 'tr' ? 'Ayarlar' : 'Settings';
    await palette.getByRole('textbox').fill(label);
    await window.keyboard.press('Enter');
    await expect(window.getByTestId('settings-page')).toBeVisible();
  });

  test('hesap girişi, komut paleti ve tanılama raporunu sunar', async () => {
    await navigate(window, '/accounts');
    await expect(
      window.getByRole('button', { name: /Add Codex Account|Codex Hesabı Ekle/ }),
    ).toBeVisible();
    await expect(
      window.getByRole('button', { name: /import|export|içe aktar|dışa aktar/i }),
    ).toHaveCount(0);
    await window.keyboard.press('Control+K');
    const palette = window.locator('[data-command-palette]');
    await expect(palette).toBeVisible();
    await expect(palette.getByRole('textbox')).toBeFocused();
    await expect(
      palette.getByRole('option', { name: /import|export|içe aktar|dışa aktar/i }),
    ).toHaveCount(0);
    await window.keyboard.press('Escape');
    await expect(palette).toHaveCount(0);
    await navigate(window, '/settings');
    await window.getByRole('tab', { name: /Advanced|Gelişmiş/ }).click();
    await expect(window.getByText(/Activity Log|Etkinlik Günlüğü/, { exact: true })).toBeVisible();
    await expect(
      window.getByRole('button', { name: /Open diagnostic report|Tanılama raporunu aç/i }),
    ).toBeVisible();
    await expect(
      window.getByRole('button', { name: /import|export|içe aktar|dışa aktar/i }),
    ).toHaveCount(0);
    await window.getByRole('tab', { name: /General|Genel/ }).click();
  });

  test('Gelişmiş sekmesinde aynı geçmiş kayıtlarını seçilen dilde gösterir', async () => {
    const home = await electronApp.evaluate(() => process.env.HOME ?? '');
    expect(path.dirname(home)).toBe(os.tmpdir());
    expect(path.basename(home)).toMatch(/^quotawing-/);
    const file = path.join(home, '.quotawing', 'activity-events.jsonl');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const events =
      [
        {
          action: 'activate',
          outcome: 'failure',
          metadata: { accountId: 'id-private', reasonCode: 'external_process' },
          target: 'Work',
        },
        {
          action: 'switch-recovery',
          outcome: 'success',
          metadata: { outcome: 'cleared' },
          target: 'id-private',
        },
        { action: 'refresh-all', outcome: 'success', metadata: { count: 3 }, target: 'codex' },
        { action: 'login-complete', outcome: 'failure', metadata: null, target: 'id-private' },
      ]
        .map((row, i) =>
          JSON.stringify({
            ...row,
            id: 'example-' + i,
            category: 'codex',
            message: 'RAW_DIAGNOSTIC',
            occurredAt: Date.now() - i * 60000,
          }),
        )
        .join('\n') + '\n';
    fs.writeFileSync(file, events);
    await window.reload();
    await waitForShell(window);
    await navigate(window, '/settings');
    for (const en of [false, true]) {
      await window.getByRole('tab', { name: en ? 'Advanced' : 'Gelişmiş' }).click();
      const panel = window.getByRole('tabpanel');
      await expect(
        panel.getByRole('button', { name: en ? 'Check for updates' : 'Güncellemeleri denetle' }),
      ).toBeVisible();
      const updates = panel.getByRole('combobox', { name: en ? 'Updates' : 'Güncellemeler' });
      await expect(updates).toHaveText(en ? 'Install automatically' : 'Bana bildir');
      await updates.click();
      await window.getByRole('option', { name: en ? 'Notify me' : 'Otomatik kur' }).click();
      await expect(updates).toHaveText(en ? 'Notify me' : 'Otomatik kur');
      await expect(panel).not.toContainText(/UNLICENSED|License|Lisans/);
      await expect(window.getByTestId('activity-event-example-0')).toContainText(
        en ? 'Another Codex process' : 'Başka bir Codex işlemi',
      );
      await expect(window.getByTestId('activity-event-example-0')).toContainText('Work');
      await expect(window.getByTestId('activity-event-example-1')).toContainText(
        en ? 'The active account was verified' : 'Etkin hesap doğrulandı',
      );
      await expect(window.getByTestId('activity-event-example-2')).toContainText(
        en ? 'Refreshed 3 accounts' : '3 hesabın bilgileri yenilendi',
      );
      await expect(panel).not.toContainText(
        /RAW_DIAGNOSTIC|id-private|external_process|switch-recovery|login-complete/,
      );
      await window.getByRole('tab', { name: en ? 'General' : 'Genel' }).click();
      await window.getByRole('combobox').click();
      await window.getByRole('option', { name: en ? 'Turkish' : 'İngilizce' }).click();
      await expect(window.getByRole('tab', { name: en ? 'Gelişmiş' : 'Advanced' })).toBeVisible();
    }
    expect(fs.readFileSync(file, 'utf8')).toBe(events);
  });

  test('275 etkinlik kaydını sayfalar ve kategori değişiminde baştan başlar', async () => {
    const launchHome = await electronApp.evaluate(() => process.env.HOME ?? '');
    expect(path.dirname(launchHome)).toBe(os.tmpdir());
    expect(path.basename(launchHome)).toMatch(/^quotawing-/);
    const activityPath = path.join(launchHome, '.quotawing', 'activity-events.jsonl');
    fs.mkdirSync(path.dirname(activityPath), { recursive: true });
    fs.writeFileSync(
      activityPath,
      Array.from({ length: 275 }, (_, index) =>
        JSON.stringify({
          id: `page-probe-${index}`,
          occurredAt: 1_000 + index,
          category: index % 3 === 0 ? 'operations' : 'codex',
          action: 'pagination-probe',
          target: null,
          outcome: 'info',
          message: `Page event ${index}`,
          metadata: null,
        }),
      ).join('\n') + '\n',
    );
    // Seeded disk events must start with a fresh renderer query cache.
    await window.reload();
    await waitForShell(window);
    await navigate(window, '/settings');
    await window.getByRole('tab', { name: /Advanced|Gelişmiş/ }).click();
    const events = window.getByTestId(/^activity-event-page-probe-/);
    await expect(events).toHaveCount(50);
    for (const count of [100, 150, 200, 250, 275]) {
      await window.getByRole('button', { name: /Load More|Daha Fazla/ }).click();
      await expect(events).toHaveCount(count);
    }
    await expect(window.getByRole('button', { name: /Load More|Daha Fazla/ })).toHaveCount(0);
    await window
      .getByRole('tabpanel')
      .getByRole('button', { name: /Operations|İşlemler/, exact: true })
      .click();
    await expect(events).toHaveCount(50);
    await window.getByRole('button', { name: /Load More|Daha Fazla/ }).click();
    await expect(events).toHaveCount(92);
    await expect(window.getByRole('button', { name: /Load More|Daha Fazla/ })).toHaveCount(0);
    await assertNoBlockingAxeViolations(window);
    await window.getByRole('tab', { name: /General|Genel/ }).click();
  });

  test('Telegram kapalı başlar, geçersiz anahtarı kaydetmez ve gizli alanı temizler', async () => {
    await navigate(window, '/settings');
    await window.getByRole('tab', { name: /Bildirimler|Notifications|Alerts/ }).click();
    const panel = window.getByTestId('telegram');
    const token = panel.locator('input[type=password]');
    await expect(panel.getByRole('status')).toHaveText(/Bağlantı kapalı|Disconnected/);
    await token.fill('invalid-fixture');
    await panel.getByRole('button', { name: /Eşleştir|Pair/ }).click();
    await expect(panel.getByRole('status')).toHaveText(/anahtarını kontrol|Check your bot token/);
    await expect(token).toHaveValue('');
    await assertNoBlockingAxeViolations(window);
    await window.getByRole('tab', { name: /General|Genel/ }).click();
  });

  test('otomatik hesap geçişi doğrudan açılır ve aynı hesapta sürdürmeden bağımsız kaydedilir', async () => {
    await navigate(window, '/settings');
    const desktop = window.getByTestId('desktop-link');
    const link = desktop.getByRole('switch', { name: /ChatGPT/ });
    const auto = desktop.getByRole('switch', {
      name: /Otomatik hesap geçişi|Automatic account switching/,
    });
    const recover = desktop.getByRole('switch', { name: /aynı hesapta|same account/ });
    await expect(link).toBeChecked();
    await link.click();
    await expect(link).not.toBeChecked();
    await expect(auto).not.toBeChecked();
    await expect(recover).not.toBeChecked();
    await expect(desktop.getByRole('checkbox')).toHaveCount(0);
    await expect(desktop.getByRole('combobox')).toHaveCount(0);
    await auto.click();
    await expect(auto).toBeChecked();
    await expect(link).toBeChecked();
    await expect(recover).not.toBeChecked();
    await expect(desktop.getByText(/%5|5%/)).toBeVisible();
    await expect(window.getByText(/Kaydedildi|Saved/, { exact: true })).toBeVisible();
    await window.reload();
    await waitForShell(window);
    await navigate(window, '/settings');
    await expect(auto).toBeChecked();
    await recover.click();
    await expect(recover).toBeChecked();
    await auto.click();
    await expect(auto).not.toBeChecked();
    await expect(recover).toBeChecked();
    await assertNoBlockingAxeViolations(window);
    await link.click();
    await expect(link).not.toBeChecked();
    await expect(recover).not.toBeChecked();
  });

  test('tema, başlangıç ve kaldırma korumalarını sunar', async () => {
    await navigate(window, '/settings');
    await expect(window.locator('.preferences-index')).toContainText('Applyron');
    const settingsTabs = window.getByRole('tab');
    await expect(settingsTabs).toHaveCount(5);
    await window.getByRole('tab', { name: /Advanced|Gelişmiş/ }).click();
    await expect(window.getByText(/Activity Log|Etkinlik Günlüğü/, { exact: true })).toBeVisible();
    await window.getByRole('tab', { name: /Removal|Kaldırma/ }).click();
    await expect(window.getByTestId('removal-settings')).toBeVisible();
    await window.getByRole('tab', { name: /General|Genel/ }).click();

    const radios = window.getByRole('radio');
    await expect(radios).toHaveCount(3);
    await radios.nth(2).click();
    await expect(window.locator('html')).toHaveClass(/dark/);
    await radios.nth(0).click();

    const startup = window.getByRole('switch', {
      name: /Start with system|Sistemle birlikte başlat/,
    });
    await startup.click();
    await expect(startup).toBeChecked();
    await startup.click();
    await expect(startup).not.toBeChecked();

    await window.getByRole('tab', { name: /Removal|Kaldırma/ }).click();
    const removal = window.getByTestId('removal-settings');
    await expect(removal.getByRole('radio').first()).toBeChecked();
    await assertNoBlockingAxeViolations(window);
    await window.getByRole('tab', { name: /General|Genel/ }).click();
  });

  test('renderer yeniden açıldığında kaldırma sonucunu gerçek IPC durumundan okur', async ({}, testInfo) => {
    const reply = await electronApp.evaluate(
      async ({ BrowserWindow, MessageChannelMain, ipcMain }) => {
        const mainWindow = BrowserWindow.getAllWindows()[0];
        if (!mainWindow) throw new Error('test window missing');
        const { port1, port2 } = new MessageChannelMain();
        const id = 'removal-confirmation-probe';
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          return await new Promise<unknown>((resolve, reject) => {
            timer = setTimeout(() => reject(new Error('removal status probe timed out')), 10_000);
            port2.on('message', (event) => {
              const value: unknown =
                typeof event.data === 'string' ? JSON.parse(event.data) : event.data;
              if (value && typeof value === 'object' && 'i' in value && value.i === id)
                resolve(value);
            });
            port2.start();
            ipcMain.emit('start-orpc-server', { ports: [port1], sender: mainWindow.webContents });
            port2.postMessage(
              JSON.stringify({
                i: id,
                p: {
                  u: 'orpc://localhost/removal/prepare',
                  b: { json: { mode: 'delete_all', confirmation: 'incorrect' } },
                },
              }),
            );
          });
        } finally {
          if (timer) clearTimeout(timer);
          port1.close();
          port2.close();
        }
      },
    );
    expect(reply).toMatchObject({
      p: {
        b: {
          json: {
            schemaVersion: 2,
            state: 'failed',
            credentialsDeleted: false,
            dataCleanup: 'not_started',
            restartRequired: false,
            errorCode: 'confirmation_required',
          },
        },
      },
    });
    await window.reload();
    await waitForShell(window);
    await navigate(window, '/settings');
    await window.getByRole('tab', { name: /Removal|Kaldırma/ }).click();
    const removal = window.getByTestId('removal-settings');
    await expect(removal.getByRole('alert')).toContainText(/written confirmation|Yazılı onay/);
    for (const close of await window.locator('[toast-close]').all()) await close.click();
    await expect(
      removal.getByRole('button', { name: /Prepare for removal|Kaldırmaya hazırla/ }),
    ).toBeEnabled();
    await assertNoBlockingAxeViolations(window);
    await window.screenshot({ path: testInfo.outputPath('removal-confirmation-error.png') });
    await window.getByRole('tab', { name: /General|Genel/ }).click();
  });

  test('hesaplar arasında geçiş yapar ve ilk hesaba döner', async () => {
    test.setTimeout(180_000);
    await navigate(window, '/accounts');
    await window.getByRole('button', { name: /^(Activate|Etkinleştir): Codex 2/i }).click();
    await expect(window.getByTestId('active-account-strip')).toContainText('Codex 2');
    await window.getByRole('button', { name: /^(Activate|Etkinleştir): Ana Operasyon/i }).click();
    await expect(window.getByTestId('active-account-strip')).toContainText('Ana Operasyon');

    await closeElectronApp(electronApp);
    await openFixture();
    await navigate(window, '/accounts');
    await expect(window.getByTestId('active-account-strip')).toContainText('Ana Operasyon');
  });

  test('dar pencerede taşmaz ve üç rotada kritik Axe ihlali üretmez', async () => {
    expect(
      await electronApp.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0]?.getMinimumSize(),
      ),
    ).toEqual([820, 640]);
    await electronApp.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]?.setSize(820, 640),
    );
    await expect.poll(() => window.evaluate(() => globalThis.innerWidth)).toBeLessThanOrEqual(820);
    if ((await window.getByRole('dialog').count()) > 0) {
      await window.keyboard.press('Escape');
      await expect(window.getByRole('dialog')).toHaveCount(0);
    }

    await navigate(window, '/accounts');
    const optionalColumns = window.locator('.account-optional-column');
    expect(await optionalColumns.count()).toBeGreaterThan(0);
    await expect(optionalColumns.first()).toBeHidden();

    for (const route of ['/', '/accounts', '/settings'] as const) {
      await navigate(window, route);
      await expect
        .poll(() =>
          window.evaluate(
            () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
          ),
        )
        .toBe(true);
      await assertNoBlockingAxeViolations(window);
    }
  });

  test('reduced-motion tercihinde pulse animasyonunu kapatır', async () => {
    await window.emulateMedia({ reducedMotion: 'reduce' });
    await navigate(window, '/');
    const pulse = window.locator('.motion-pulse').first();
    await expect(pulse).toBeVisible();
    expect(await pulse.evaluate((element) => getComputedStyle(element).animationName)).toBe('none');
  });

  test('Linux Codex-only görsel baseline ile eşleşir', async () => {
    test.skip(process.platform !== 'linux');
    await electronApp.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]?.setSize(1200, 800),
    );
    for (const [route, name] of [
      ['/', 'dashboard'],
      ['/accounts', 'accounts'],
      ['/settings', 'settings'],
    ] as const) {
      await prepareVisualRoute(window, route);
      await expect(window).toHaveScreenshot(`${name}-linux.png`, {
        maxDiffPixelRatio: 0.0005,
      });
    }
  });

  test('arka plan snapshot güncellemesini sayfa yenilemeden Dashboard’a taşır', async () => {
    await navigate(window, '/');
    const activeSurface = window.getByTestId('dashboard-active-account');
    const documentMarker = `monitor-${Date.now()}`;
    await window.evaluate((marker) => {
      document.documentElement.dataset.e2eDocument = marker;
    }, documentMarker);
    const before = await activeSurface.textContent();
    const recommendation = window.getByTestId('account-recommendation');
    await expect(recommendation).toContainText('Codex 2');

    const capture = await electronApp.evaluateHandle(({ Tray }) => {
      const original = Tray.prototype.setImage;
      const samples: number[] = [];
      Tray.prototype.setImage = function (image) {
        if (typeof image !== 'string') {
          const pixels = image.toBitmap();
          let area = 0;
          let orange = 0;
          for (let i = 0; i < pixels.length; i += 4) {
            area += pixels[i + 3];
            if (pixels[i + 2] > pixels[i] + 15) orange += pixels[i + 3];
          }
          samples.push((100 * orange) / area);
        }
        original.call(this, image);
      };
      return {
        samples,
        restore: () => {
          Tray.prototype.setImage = original;
        },
      };
    });
    try {
      const remainingPercent = await electronApp.evaluate(({ app }) => {
        if (!('refreshFixtureMonitor' in app) || typeof app.refreshFixtureMonitor !== 'function')
          throw new Error('Missing E2E monitor fixture');
        return app.refreshFixtureMonitor() as number;
      });

      await expect
        .poll(() => capture.evaluate(({ samples }) => samples.at(-1)))
        .toBeCloseTo(remainingPercent, -1);
      await expect(activeSurface).toContainText(`%${remainingPercent}`);
    } finally {
      await capture.evaluate(({ restore }) => restore());
      await capture.dispose();
    }
    await expect(recommendation).toContainText('Ekip 3');
    expect(await activeSurface.textContent()).not.toBe(before);
    await expect(window.locator('html')).toHaveAttribute('data-e2e-document', documentMarker);
    await expect(window.getByTestId('dashboard-account-freshness')).not.toContainText(
      /out of date|güncel değil/i,
    );
    await navigate(window, '/accounts');
    await expect(recommendation).toContainText('Ekip 3');
    const inactive = window.locator('[data-account-ref="fixture-record-02"]');
    await expect(inactive.getByTestId('reset-count').locator('strong')).toHaveText('4');
    await expect(inactive).toContainText('%60');
    await window
      .getByTestId('active-account-strip')
      .getByRole('button', { name: /Ana Operasyon/ })
      .click();
    await expect(window.getByTestId('account-details-content').locator('time')).toHaveAttribute(
      'datetime',
      '2026-07-20T12:01:00.000Z',
    );
    await window.keyboard.press('Escape');
    await expect(window.locator('html')).toHaveAttribute('data-e2e-document', documentMarker);
  });

  test('toplu silme hedeflerini geniş ve dar pencerede görünür tutar', async () => {
    for (const [width, height] of [
      [1200, 800],
      [820, 640],
    ] as const) {
      await electronApp.evaluate(
        ({ BrowserWindow }, bounds) => {
          BrowserWindow.getAllWindows()[0].setSize(bounds.width, bounds.height);
        },
        { width, height },
      );
      const detailsDialog = window
        .getByRole('dialog')
        .filter({ has: window.getByTestId('account-details-content') });
      if ((await detailsDialog.count()) > 0) {
        await detailsDialog.getByRole('button', { name: /Close|Kapat/ }).click();
        await expect(detailsDialog).toHaveCount(0);
      }
      await navigate(window, '/accounts');
      const rowCheckboxes = window
        .getByTestId('codex-account-table')
        .locator('tbody [role="checkbox"]');
      await rowCheckboxes.nth(0).click();
      await rowCheckboxes.nth(1).click();
      await window.getByRole('button', { name: /Delete Selected|Seçilenleri Sil/ }).click();

      const dialog = window.getByRole('dialog');
      const targets = window.getByTestId('bulk-delete-targets');
      await expect(targets).toBeVisible();
      await expect(targets.locator('li')).toHaveCount(2);
      await expect(
        dialog.getByRole('button', { name: /Start Deletion|Silme İşlemini Başlat/ }),
      ).toBeVisible();
      // The opening transform changes the bounding box until it settles.
      await dialog.evaluate(async (node) => {
        await Promise.all(node.getAnimations().map((animation) => animation.finished));
      });
      const bounds = await dialog.boundingBox();
      expect(bounds).not.toBeNull();
      expect(bounds!.y).toBeGreaterThanOrEqual(0);
      expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(height);

      await window.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
      await window.getByRole('button', { name: /Clear Selection|Seçimi Temizle/ }).click();
    }
  });

  test('renderer çökmesinden kullanıcı kontrollü reload ile ORPC ve hesap durumunu geri getirir', async () => {
    await navigate(window, '/accounts');
    const activeIdentity = await window.getByTestId('active-account-strip').textContent();
    const expectedActiveIdentity = activeIdentity?.includes('Ana Operasyon')
      ? 'Ana Operasyon'
      : 'Codex 2';

    await electronApp.evaluate(async ({ BrowserWindow, dialog }) => {
      const contents = BrowserWindow.getAllWindows()[0].webContents;
      const original = dialog.showMessageBox;
      try {
        Object.defineProperty(dialog, 'showMessageBox', {
          configurable: true,
          value: async () => ({ response: 0, checkboxChecked: false }),
        });
        const loaded = new Promise<void>((resolve) =>
          contents.once('did-finish-load', () => resolve()),
        );
        contents.forcefullyCrashRenderer();
        await loaded;
      } finally {
        Object.defineProperty(dialog, 'showMessageBox', {
          configurable: true,
          writable: true,
          value: original,
        });
      }
    });

    await expect
      .poll(
        () =>
          electronApp.evaluate(async ({ BrowserWindow }) => {
            const mainWindow = BrowserWindow.getAllWindows()[0];
            if (!mainWindow || mainWindow.webContents.isCrashed()) {
              return { shellVisible: false, activeIdentity: '', dashboardVisible: false };
            }

            return await mainWindow.webContents.executeJavaScript(`(() => {
              const shell = document.querySelector('nav.app-nav');
              const activeAccount = document.querySelector(
                '[data-testid="dashboard-active-account"]',
              );
              return {
                shellVisible: Boolean(shell),
                activeIdentity: activeAccount?.textContent ?? '',
                dashboardVisible: Boolean(activeAccount),
              };
            })()`);
          }),
        { timeout: 15_000 },
      )
      .toEqual({
        shellVisible: true,
        activeIdentity: expect.stringContaining(expectedActiveIdentity),
        dashboardVisible: true,
      });
  });
});

for (const language of ['en', 'tr'] as const) {
  test(`${language}: aktivasyon yanıtını kaybedince reload aynı işlemi izler`, async ({}, testInfo) => {
    const app = await launchPackagedElectronAppWithOptions({
      env: {
        QUOTAWING_E2E_ACTIVATION_DELAY_MS: '10000',
      },
    });
    try {
      const page = await waitForPackagedFirstWindow(app);
      await waitForShell(page);
      await app.evaluate(
        ({ BrowserWindow }, narrow) =>
          BrowserWindow.getAllWindows()[0]?.setSize(narrow ? 820 : 1200, narrow ? 640 : 800),
        language === 'tr',
      );
      await page.evaluate((locale) => {
        localStorage.setItem('lang', locale);
        localStorage.setItem('theme', locale === 'tr' ? 'dark' : 'light');
      }, language);
      await page.reload();
      await waitForShell(page);
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await navigate(page, '/accounts');
      for (const close of await page.locator('[toast-close]').all()) await close.click();
      // Shorten only the next actual IPC timeout. Subsequent status calls retain the normal timeout.
      const activateButton = page.getByRole('button', {
        name: /^(Activate|Etkinleştir): Codex 2/i,
      });
      await expect(activateButton).toBeEnabled();
      await activateButton.evaluate((button) => {
        if (!(button instanceof HTMLButtonElement)) throw new Error('activation button missing');
        const original = window.setTimeout;
        const shortenedTimeout = (handler: TimerHandler, delay?: number, ...args: unknown[]) => {
          if (delay === 60_000) {
            Object.defineProperty(window, 'setTimeout', { configurable: true, value: original });
            document.documentElement.dataset.activationTimeoutShortened = 'true';
            return original(handler, 300, ...args);
          }
          return original(handler, delay, ...args);
        };
        Object.defineProperty(window, 'setTimeout', {
          configurable: true,
          value: shortenedTimeout,
        });
        // The synchronous click guarantees this activation owns the shortened timer.
        button.click();
      });
      await expect(page.locator('html')).toHaveAttribute(
        'data-activation-timeout-shortened',
        'true',
      );
      const saved = await page.evaluate(
        () =>
          JSON.parse(localStorage.getItem('quotawing.pendingCodexActivation') ?? 'null') as {
            accountId: string;
            transactionId: string;
          } | null,
      );
      expect(saved?.accountId).toBe('fixture-record-02');
      if (!saved) throw new Error('activation identity missing');
      const bridge = page.getByTestId('codex-account-bridge-strip');
      await expect(bridge).toHaveAttribute('data-bridge-state', 'observing');
      await expect(
        page.getByRole('button', { name: /^(Activate|Etkinleştir): Codex 5/i }),
      ).toBeDisabled();
      await bridge.screenshot({ path: testInfo.outputPath('activation-pending.png') });
      await navigate(page, '/');
      await navigate(page, '/accounts');
      await expect(bridge).toHaveAttribute('data-bridge-state', 'observing');
      await page.reload();
      await waitForShell(page);
      await navigate(page, '/accounts');
      await expect(bridge).toHaveAttribute('data-bridge-state', 'observing');
      expect(
        await page.evaluate(() =>
          JSON.parse(localStorage.getItem('quotawing.pendingCodexActivation') ?? 'null'),
        ),
      ).toEqual(saved);
      await expect(
        page.getByRole('button', { name: /^(Activate|Etkinleştir): Codex 5/i }),
      ).toBeDisabled();
      await assertNoBlockingAxeViolations(page, '[data-testid="codex-account-bridge-strip"]');
      await expect(page.getByTestId('active-account-strip')).toContainText('Codex 2', {
        timeout: 15_000,
      });
      await expect(
        page.getByRole('button', { name: /^(Activate|Etkinleştir): Codex 5/i }),
      ).toBeEnabled();
      expect(
        await page.evaluate(() => localStorage.getItem('quotawing.pendingCodexActivation')),
      ).toBeNull();
      expect(await readActivationStatus(app, saved)).toMatchObject({
        p: {
          b: {
            json: {
              ...saved,
              state: 'completed',
              result: { transactionId: saved.transactionId, account: { id: saved.accountId } },
            },
          },
        },
      });
    } finally {
      await closeElectronApp(app);
    }
  });
}

test('bilinmeyen aktivasyonu yalnız açık eylemle aynı kimlikle yeniden dener', async ({}, testInfo) => {
  const app = await launchPackagedElectronAppWithOptions({
    env: {
      QUOTAWING_E2E_ACTIVATION_DELAY_MS: '1000',
    },
  });
  try {
    const page = await waitForPackagedFirstWindow(app);
    await waitForShell(page);
    const saved = { accountId: 'fixture-record-02', transactionId: 'e2e-explicit-same-id' };
    await page.evaluate((request) => {
      localStorage.setItem('quotawing.pendingCodexActivation', JSON.stringify(request));
      localStorage.setItem('lang', 'tr');
    }, saved);
    await page.reload();
    await waitForShell(page);
    await expect.poll(() => trayMenu(app)).toContain('Geçişi Hesaplar ekranında kontrol edin');
    const opening = app.waitForEvent('window');
    await trayMenu(app, 'quick');
    const picker = await opening;
    await expect(picker.getByRole('status')).toContainText(
      'Geçişi Hesaplar ekranında kontrol edin',
    );
    await expect(picker.getByRole('button', { name: /Codex 2/ })).toHaveCount(0);
    await picker.getByRole('button', { name: 'Hesapları aç' }).click();
    for (const close of await page.locator('[toast-close]').all()) await close.click();
    const retry = page.getByTestId('codex-activation-retry');
    await expect(retry).toBeVisible();
    await expect(page.getByTestId('active-account-strip')).toContainText('Ana Operasyon');
    await expect(page.getByRole('button', { name: /^Etkinleştir: Codex 5/i })).toBeDisabled();
    await page.screenshot({ path: testInfo.outputPath('activation-unknown.png') });
    await retry.focus();
    await expect(retry).toBeFocused();
    await assertNoBlockingAxeViolations(page);
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('active-account-strip')).toContainText('Codex 2');
    expect(
      await page.evaluate(() => localStorage.getItem('quotawing.pendingCodexActivation')),
    ).toBeNull();
    expect(await readActivationStatus(app, saved)).toMatchObject({
      p: { b: { json: { ...saved, state: 'completed' } } },
    });
  } finally {
    await closeElectronApp(app);
  }
});

async function trayMenu(instance: ElectronApplication, click?: string) {
  // Dashboard and Linux tray receive the update separately. Wait for the menu
  // to publish the action before dispatching it exactly once.
  if (click)
    await expect
      .poll(() =>
        instance.evaluate(({ app }, id) => {
          const menu = (
            app as Electron.App & { getFixtureTray: () => Electron.Menu }
          ).getFixtureTray();
          return menu.getMenuItemById(id)?.enabled;
        }, click),
      )
      .toBe(true);
  return instance.evaluate(({ app }, id) => {
    const menu = (app as Electron.App & { getFixtureTray: () => Electron.Menu }).getFixtureTray();
    if (id) {
      const item = menu.getMenuItemById(id);
      if (!item?.enabled) throw new Error('Tray action not enabled: ' + id);
      item.click();
    }
    return menu.items.map((item) => item.label);
  }, click);
}

test('hızlı geçiş tepsi, klavye ve ana ekranda aynı işlemi izler', async () => {
  const app = await launchPackagedElectronAppWithOptions({
    env: { QUOTAWING_E2E_ACTIVATION_DELAY_MS: '1600' },
  });
  try {
    const page = await waitForPackagedFirstWindow(app);
    await waitForShell(page);
    const active = page.getByTestId('dashboard-active-account');
    await expect(active).toContainText('Ana Operasyon');
    await expect
      .poll(() => trayMenu(app))
      .toEqual(
        expect.arrayContaining([
          expect.stringContaining('Ana Operasyon'),
          expect.stringContaining('Codex 2'),
          expect.stringContaining('%77'),
          expect.stringContaining('Giriş gerekli (2)'),
          expect.stringContaining('Kota kritik (2)'),
        ]),
      );
    const opened = app.waitForEvent('window');
    await trayMenu(app, 'quick');
    const picker = await opened;
    await expect(picker.getByRole('button', { name: /Codex 2/ })).toBeFocused();
    expect(await picker.evaluate(() => typeof window.electron)).toBe('undefined');
    await expect(picker.getByText(/Yenilenme ·/)).toHaveCount(2);
    await expect(picker.getByRole('button', { name: 'Hesapları yenile' })).toBeEnabled();
    await expect
      .poll(() => picker.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      .toBe(true);
    await assertNoBlockingAxeViolations(picker);
    const search = picker.getByRole('searchbox');
    await search.fill('Ekip 3');
    await expect(picker.getByRole('button', { name: /Codex 2/ })).toHaveCount(0);
    await search.fill('');
    await picker.keyboard.press('ArrowDown');
    await expect(picker.getByRole('button', { name: /Codex 2/ })).toBeFocused();
    await picker.keyboard.press('ArrowDown');
    await picker.keyboard.press('Enter');
    await expect(picker.getByRole('heading', { name: 'Bu hesaba geçilsin mi?' })).toBeVisible();
    await expect(picker.getByText(/^Ekip 3/)).toBeVisible();
    await picker.keyboard.down('Escape');
    await expect.poll(() => picker.isClosed()).toBe(true);
    await expect.poll(() => page.evaluate(() => document.hasFocus())).toBe(true);
    await expect(active).toContainText('Ana Operasyon');

    // A tray selection must not unhide the dashboard when the user cancels.
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.hide());
    await expect(page.locator('html')).toHaveAttribute('data-hidden', '');
    const selection = app.waitForEvent('window');
    await app.evaluate(({ app }) => {
      const menu = (app as Electron.App & { getFixtureTray: () => Electron.Menu }).getFixtureTray();
      const item = menu.items
        .find((entry) => entry.label === 'Hesap seç')
        ?.submenu?.items.find((entry) => entry.label.startsWith('Ekip 3'));
      if (!item?.enabled) throw new Error('Missing tray account');
      item.click();
    });
    const chosen = await selection;
    await expect(chosen.getByText(/^Ekip 3/)).toBeVisible();
    await expect(chosen.getByRole('button', { name: 'Hesaba geç', exact: true })).toBeFocused();
    await chosen.keyboard.down('Escape');
    await expect.poll(() => chosen.isClosed()).toBe(true);
    expect(
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.isVisible()),
    ).toBe(false);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.show());

    await expect(page.locator('html')).not.toHaveAttribute('data-hidden', '');
    const review = app.waitForEvent('window');
    await trayMenu(app, 'recommended');
    const confirm = await review;
    await expect(confirm.getByRole('button', { name: 'Hesaba geç', exact: true })).toBeFocused();
    await confirm.keyboard.press('Enter');
    await confirm.evaluate(() =>
      window.quickSwitch!.send({ kind: 'activate', id: 'fixture-record-02' }),
    );
    await expect.poll(() => trayMenu(app)).toContain('İşlem sürüyor…');
    await expect(page.getByTestId('account-recommendation')).not.toBeVisible();
    await expect.poll(() => confirm.isClosed()).toBe(true);
    await expect(active).toContainText('Codex 2');
    await expect.poll(async () => (await trayMenu(app))[0]).toContain('Codex 2');
    await trayMenu(app, 'refresh');
    await expect.poll(() => trayMenu(app)).toContain('Hesapları yenile');
  } finally {
    await closeElectronApp(app);
  }
});

test('hızlı geçiş kayıt hatasında hesabı değiştirmez ve Hesaplar ekranına döner', async () => {
  const app = await launchPackagedElectronAppWithOptions();
  try {
    const page = await waitForPackagedFirstWindow(app);
    await waitForShell(page);
    await expect(page.getByTestId('account-recommendation')).toContainText('Codex 2');
    await page.evaluate(() => {
      const write = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (key === 'quotawing.pendingCodexActivation')
          throw new Error('fixture storage unavailable');
        write.call(this, key, value);
      };
    });
    const opening = app.waitForEvent('window');
    await trayMenu(app, 'recommended');
    const picker = await opening;
    await picker.getByRole('button', { name: 'Hesaba geç', exact: true }).click();
    await expect(picker.getByRole('status')).toContainText('Geçiş doğrulanamadı');
    await picker.getByRole('button', { name: 'Hesapları aç' }).click();
    await expect(page.getByTestId('active-account-strip')).toContainText('Ana Operasyon');
  } finally {
    await closeElectronApp(app);
  }
});

test('hızlı geçiş kısayolu çakışınca tepsi kullanılabilir', async () => {
  test.skip(
    process.platform !== 'linux' ||
      process.env.QUOTAWING_TEST_DESKTOP === '1' ||
      !process.env.QUOTAWING_TEST_ARTIFACT_DIR,
  );
  const owner = await launchPackagedElectronAppWithOptions();
  let second: ElectronApplication | undefined;
  try {
    const first = await waitForPackagedFirstWindow(owner);
    await waitForShell(first);
    expect(await first.evaluate(() => window.electron.quickShortcutAvailable())).toBe(true);
    second = await launchPackagedElectronAppWithOptions();
    const page = await waitForPackagedFirstWindow(second);
    await waitForShell(page);
    await navigate(page, '/settings');
    await expect(page.getByText(/Kısayol kullanılamıyor/)).toBeVisible();
    const opening = second.waitForEvent('window');
    await trayMenu(second, 'quick');
    const picker = await opening;
    await expect(picker.getByRole('button', { name: /Codex 2/ })).toBeFocused();
    await picker.keyboard.down('Escape');
  } finally {
    await closeElectronApp(second);
    await closeElectronApp(owner);
  }
});

async function notices(app: ElectronApplication) {
  return app.evaluate(({ app }) =>
    (app as Electron.App & { getFixtureNotifications: () => string[] }).getFixtureNotifications(),
  );
}

test('kişiselleştirme ve bildirim tercihleri uygulama yeniden başlatıldığında korunur', async ({}, testInfo) => {
  const profile = testInfo.outputPath('restart-home');
  let app = await launchPackagedElectronAppWithOptions({ profile });
  try {
    let page = await waitForPackagedFirstWindow(app);
    await waitForShell(page);
    await navigate(page, '/accounts');
    await expect
      .poll(() => notices(app))
      .toEqual([expect.stringContaining('Kota eşiğine ulaşıldı (2)')]);
    expect((await notices(app)).join(' ')).not.toMatch(/@|Codex 7|Codex 11/);
    const row = page.locator('[data-account-ref="fixture-record-02"]');
    await row.click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: 'Favori', exact: true }).click();
    await dialog.getByRole('switch', { name: 'Otomatik geçişten hariç tut' }).click();
    await dialog.getByLabel('Grup', { exact: true }).fill('Atölye');
    await dialog.getByLabel('Etiket', { exact: true }).fill('Video');
    await dialog.getByRole('radio', { name: 'Mor', exact: true }).check();
    await dialog.getByLabel('Not', { exact: true }).fill('Hafta içi');
    await dialog.getByRole('button', { name: 'Düzeni kaydet' }).click();
    await expect(dialog.getByRole('status')).toHaveText('Kaydedildi');
    await assertNoBlockingAxeViolations(page, '[data-testid="account-details-content"]');
    await page.keyboard.press('Escape');
    await expect(row).toContainText('Atölye');
    await expect(row).toContainText('Video');
    await page.getByRole('button', { name: 'Favoriler', exact: true }).click();
    await expect(page.locator('tbody tr')).toHaveCount(1);
    await page.getByRole('button', { name: 'Favoriler', exact: true }).click();
    await page.getByLabel('Hesapları sırala').click();
    await page.getByRole('option', { name: 'Özel sıralama' }).click();
    await row.getByRole('button', { name: /aşağı taşı/ }).click();
    await expect(page.locator('tbody tr').first()).toContainText('Ekip 3');
    await row.getByRole('button', { name: /diğer eylemler/ }).click();
    await page.getByRole('menuitem', { name: 'Arşivle' }).click();
    await expect(row).toHaveCount(0);
    await expect(page.getByTestId('account-recommendation')).toContainText('Ekip 3');
    await expect
      .poll(async () => (await trayMenu(app)).some((label) => label.includes('Codex 2')))
      .toBe(false);
    const opening = app.waitForEvent('window');
    await trayMenu(app, 'quick');
    const picker = await opening;
    await expect(picker.getByRole('button', { name: /Ekip 3/ })).toBeFocused();
    await expect(picker.getByText('Codex 2')).toHaveCount(0);
    await picker.keyboard.down('Escape');
    await expect.poll(() => picker.isClosed()).toBe(true);
    await page.keyboard.press('Control+K');
    const palette = page.locator('[data-command-palette]');
    await palette.getByRole('textbox').fill('Codex 2');
    await expect(palette.getByRole('option', { name: /Codex 2/ })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await navigate(page, '/');
    await expect(page.getByTestId('account-recommendation')).toContainText('Ekip 3');
    await navigate(page, '/settings');
    await page.getByRole('radio', { name: 'Koyu' }).click();
    await page.getByRole('tab', { name: 'Bildirimler' }).click();
    await page.getByRole('switch', { name: 'Sessiz mod' }).click();
    await page.getByRole('switch', { name: 'Kota yenilenince' }).click();
    await page.getByLabel('Kısa dönem (%)').fill('45');
    await page.getByLabel('Haftalık (%)').fill('22');
    await page.getByLabel('Haftalık (%)').press('Enter');
    await assertNoBlockingAxeViolations(page);
    await page.getByRole('tab', { name: 'Gelişmiş' }).click();
    await expect(page.getByText('Platform', { exact: true })).toBeVisible();
    await expect(page.getByText('Etkinlik Günlüğü', { exact: true })).toBeVisible();
    await expect
      .poll(async () =>
        page.evaluate(
          () => JSON.parse(localStorage.getItem('quotawing.notificationHistory') ?? '{}') as object,
        ),
      )
      .not.toEqual({});
    await closeElectronApp(app);
    app = await launchPackagedElectronAppWithOptions({ profile });
    page = await waitForPackagedFirstWindow(app);
    await waitForShell(page);
    await expect(page.locator('html')).toHaveClass(/dark/);
    await expect(page.getByTestId('account-recommendation')).toContainText('Ekip 3');
    await navigate(page, '/settings');
    await page.getByRole('tab', { name: 'Bildirimler' }).click();
    await expect(page.getByRole('switch', { name: 'Sessiz mod' })).toBeChecked();
    await expect(page.getByRole('switch', { name: 'Kota yenilenince' })).not.toBeChecked();
    await expect(page.getByLabel('Kısa dönem (%)')).toHaveValue('45');
    await expect(page.getByLabel('Haftalık (%)')).toHaveValue('22');
    await navigate(page, '/accounts');
    await page.getByRole('button', { name: 'Arşiv (1)' }).click();
    await expect(page.getByTestId('archived-accounts')).toContainText('Codex 2');
    await page.getByRole('button', { name: 'Arşivden çıkar' }).click();
    await expect(page.getByLabel('Hesapları sırala')).toContainText('Özel sıralama');
    await expect(page.locator('tbody tr').first()).toContainText('Ekip 3');
    await page.getByRole('button', { name: 'Favoriler', exact: true }).click();
    const restored = page.locator('tbody tr');
    await expect(restored).toHaveCount(1);
    await expect(restored).toContainText('Codex 2');
    await expect(restored).toContainText('Yalnızca elle');
    await restored.click();
    await expect(page.getByRole('switch', { name: 'Otomatik geçişten hariç tut' })).toBeChecked();
    await expect(page.getByRole('textbox', { name: 'Not', exact: true })).toHaveValue('Hafta içi');
    await expect(page.getByRole('radio', { name: 'Mor' })).toBeChecked();
    await expect(page.getByRole('dialog').getByLabel('Grup', { exact: true })).toHaveValue(
      'Atölye',
    );
    await expect(page.getByLabel('Etiket', { exact: true })).toHaveValue('Video');
    expect(await notices(app)).toEqual([]);
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: /^Etkinleştir: Codex 2/i }).click();
    await expect(page.getByTestId('active-account-strip')).toContainText('Codex 2');
    await expect(page.getByTestId('active-account-strip')).toContainText('Yalnızca elle');
  } finally {
    await closeElectronApp(app);
  }
});

test('veri koruma ayarları ve gizlilik modu tepside ve hızlı seçimde tutarlıdır', async () => {
  const app = await launchPackagedElectronAppWithOptions({});
  try {
    const page = await waitForPackagedFirstWindow(app);
    await waitForShell(page);
    await navigate(page, '/settings');
    await page.getByRole('tab', { name: 'Veriler' }).click();
    const panel = page.getByTestId('data-settings');
    const retention = panel.getByRole('combobox', { name: 'Saklama süresi' });
    await expect(retention).toBeEnabled();
    await expect(retention).toHaveValue('0');
    await retention.selectOption('7');
    await expect(panel.getByRole('button', { name: 'Geçmişi sil' })).toBeVisible();
    await retention.selectOption('0');
    await panel.getByRole('button', { name: 'Sil', exact: true }).click();
    await expect(retention).toHaveValue('0');
    await panel.getByRole('button', { name: 'Yedek oluştur' }).click();
    await panel.getByLabel('Yedek parolası').fill('fixture-only-1');
    await panel.getByLabel('Parolayı tekrarlayın').fill('fixture-only-2');
    await panel.getByRole('button', { name: 'Yedek oluştur' }).click();
    await expect(panel.getByRole('status')).toContainText('kontrol edin');
    await assertNoBlockingAxeViolations(page);
    await page.keyboard.press('Control+Shift+F9');
    const masked = page.getByTestId('private-panel');
    await expect(masked).toBeVisible();
    await expect(masked).toContainText('Hesap 01');
    await expect(masked).not.toContainText(/Ana Operasyon|Codex 2|Ekip 3|@/);
    await expect
      .poll(() => trayMenu(app))
      .not.toEqual(expect.arrayContaining([expect.stringContaining('Ana Operasyon')]));
    const opened = app.waitForEvent('window');
    await trayMenu(app, 'quick');
    const picker = await opened;
    await expect(picker.locator('body')).toContainText('Hesap');
    await expect(picker.locator('body')).not.toContainText(/Ana Operasyon|Codex 2|Ekip 3|@/);
    await picker.keyboard.down('Escape');
    await expect.poll(() => picker.isClosed()).toBe(true);
    await page.reload();
    await expect(masked).toBeVisible();
    await masked.getByRole('button', { name: /Gizlilikten çık/ }).click();
    await waitForShell(page);
    await expect
      .poll(() => trayMenu(app))
      .toEqual(expect.arrayContaining([expect.stringContaining('Ana Operasyon')]));
  } finally {
    await closeElectronApp(app);
  }
});

test('şifreli yedek önizlemesi yanlış parolayı reddeder ve yalnız eklenebilir hesapları gösterir', async () => {
  const { writeArchive } = await import('../../protection/archive');
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'quotawing-preview-'));
  const file = path.join(folder, 'example.cax');
  const password = 'temporary-fixture-key';
  const app = await launchPackagedElectronAppWithOptions({});
  try {
    await writeArchive(
      file,
      {
        created: Date.now(),
        records: [
          {
            email: 'fixture@example.invalid',
            label: 'Kurtarma denemesi',
            priority: 1,
            workspace: null,
            accountId: 'recovery',
            authMode: 'chatgpt',
            auth: {
              auth_mode: 'chatgpt',
              last_refresh: null,
              OPENAI_API_KEY: null,
              tokens: {
                account_id: 'recovery',
                id_token: 'local-id-token',
                access_token: 'sensitive-archive-token',
                refresh_token: 'local-refresh-token',
              },
            },
          },
        ],
      },
      password,
    );
    await app.evaluate(({ dialog }, filePath) => {
      Object.defineProperty(dialog, 'showOpenDialog', {
        configurable: true,
        value: async () => ({ canceled: false, filePaths: [filePath] }),
      });
    }, file);
    const page = await waitForPackagedFirstWindow(app);
    await waitForShell(page);
    await navigate(page, '/settings');
    await page.getByRole('tab', { name: 'Veriler' }).click();
    const panel = page.getByTestId('data-settings');
    const preview = async (secret: string) => {
      await panel.getByRole('button', { name: 'Yedeği incele' }).click();
      await panel.getByLabel('Yedek parolası').fill(secret);
      await panel.getByRole('button', { name: 'Yedeği incele' }).click();
      await expect(panel.locator('input[type=password]')).toHaveCount(0);
    };
    await preview('wrong-fixture-key');
    await expect(panel.getByRole('status')).toContainText('Parola yanlış');
    await expect(panel.getByText('Kurtarma denemesi')).toHaveCount(0);
    await preview(password);
    await expect(panel.getByText('Kurtarma denemesi')).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Yeni hesapları ekle' })).toBeEnabled();
    await expect(panel).not.toContainText(/sensitive-archive-token|local-refresh-token/);
    await panel.getByRole('button', { name: 'Vazgeç' }).click();
    await expect(panel.getByText('Kurtarma denemesi')).toHaveCount(0);
  } finally {
    await closeElectronApp(app);
    fs.rmSync(folder, { recursive: true, force: true });
  }
});
