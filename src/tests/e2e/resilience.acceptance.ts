import { expect, test, type ElectronApplication } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { closeElectronApp } from './helpers/electron';
import { control, launchScenario } from './helpers/scenario';

test('isolates pending approvals through offline switch, rollback and restart', async () => {
  expect(process.env.QUOTAWING_PRIVATE_PID).toBe('1');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'quotawing-test-'));
  let app: ElectronApplication | undefined;
  const canary = /access-canary-|refresh-canary-|telegram_canary_|archive-canary-/;
  const active = (id: string) => ({ count: 2, active: [id], live: id, pending: false });
  try {
    const first = await launchScenario(home);
    app = first.app;
    const state = () => control(app!, 'state');
    expect(await state()).toMatchObject(active('a'));
    await control(app, 'connect', true);
    expect(await control(app, 'messaging', true)).toBe('connected');
    await first.page.locator('nav.app-nav a[href="/settings"]').click();
    await first.page.getByRole('tab', { name: /Bildirimler|Notifications|Alerts/ }).click();
    const panel = first.page.getByTestId('telegram');
    await expect(panel.getByText(/tüm hesap ve projeler|all accounts and projects/)).toBeVisible();
    await expect(panel.getByRole('checkbox')).toHaveCount(13);
    await expect(
      panel.getByText(
        /İzin verilen projeler|Allowed projects|Hesap ve çalışma alanı|Accounts and workspaces/,
      ),
    ).toHaveCount(0);
    await control(app, 'prompt');
    await expect
      .poll(state)
      .toMatchObject({ waiting: 2, cards: [expect.anything(), expect.anything()] });
    const old = (await state()).cards;
    await control(app, 'network', false);
    await expect.poll(state).toMatchObject({ telegram: 'network' });
    const change = { account: 'b', transaction: 'switch-b' };
    expect(await control(app, 'change', change)).toBe('completed');
    expect(await state()).toMatchObject(active('b'));
    await control(app, 'connect', false);
    await control(app, 'connect', true);
    await control(app, 'prompt');
    for (const card of old) await control(app, 'answer', card);
    await control(app, 'network', true);
    await expect.poll(state, { timeout: 15000 }).toMatchObject({
      inbox: 0,
      telegram: 'connected',
      waiting: 2,
      decisions: [],
      cards: Array(4).fill(expect.anything()),
    });
    const fresh = (await state()).cards[2];
    for (let i = 0; i < 2; i++) await control(app, 'answer', fresh);
    await expect.poll(state).toMatchObject({
      waiting: 1,
      decisions: [{ workspace: 'b', id: 1 }],
      retired: expect.arrayContaining([fresh.message]),
    });
    expect(await control(app, 'locked')).toBe(true);
    expect(await control(app, 'corrupt')).toBe(true);
    expect(await control(app, 'verify')).toEqual([true, true]);
    expect(await state()).toMatchObject({ ...active('b'), decisions: [{ workspace: 'b', id: 1 }] });
    expect(
      await first.page.evaluate(() => document.body.innerText + JSON.stringify(localStorage)),
    ).not.toMatch(canary);
    await closeElectronApp(app);
    app = (await launchScenario(home)).app;
    expect(await state()).toMatchObject(active('b'));
    const probes = (await state()).probes;
    expect(await control(app, 'change', change)).toBe('completed');
    expect((await state()).probes).toBe(probes);
    await control(app, 'connect', true);
    expect(await control(app, 'messaging', true)).toBe('connected');
    await control(app, 'prompt');
    await control(app, 'answer', fresh);
    await expect.poll(state).toMatchObject({ waiting: 2, inbox: 0 });
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(await state()).toMatchObject({ decisions: [], cards: [] });
    expect(await control(app, 'change', { account: 'a', transaction: 'failed', fail: true })).toBe(
      'rolled_back',
    );
    expect(await state()).toMatchObject(active('b'));
    expect(await control(app, 'verify')).toEqual([true, true]);
    await closeElectronApp(app);
    app = undefined;
    for (const relative of fs.readdirSync(home, { recursive: true, encoding: 'utf8' })) {
      if (
        relative === '.codex/auth.json' ||
        relative.startsWith('quotawing-e2e/userData/fixture-vault/')
      )
        continue;
      const file = path.join(home, relative);
      if (fs.lstatSync(file).isFile())
        expect(canary.test(fs.readFileSync(file, 'latin1')), relative).toBe(false);
    }
  } finally {
    await closeElectronApp(app);
    fs.rmSync(home, { recursive: true, force: true });
  }
});
