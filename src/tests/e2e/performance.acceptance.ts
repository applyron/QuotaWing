import { expect, test, type Page } from '@playwright/test';
import { setTimeout as wait } from 'node:timers/promises';
import { readRuntimeProcesses, runtimeCpu } from '../../../scripts/lib/runtime-processes.mjs';
import { summarizePerformanceSamples } from '../../../scripts/lib/performance-budget.mts';
import { closeElectronApp } from './helpers/electron';
import { control, launchScenario } from './helpers/scenario';
import budgets from '../../../config/performance/budgets.json';

async function frames(page: Page) {
  // Measure from the renderer clock, not from the Playwright round trips.
  const recording = page.evaluate(
    () =>
      new Promise<number[]>((resolve) => {
        let previous = 0;
        const times: number[] = [];
        function frame(time: number) {
          if (previous) times.push(time - previous);
          previous = time;
          if (times.length === 120) resolve(times);
          else requestAnimationFrame(frame);
        }
        requestAnimationFrame(frame);
      }),
  );
  for (const route of ['/accounts', '/settings', '/', '/accounts', '/settings', '/']) {
    await page.locator('nav.app-nav a[href="' + route + '"]').click();
    await wait(180);
  }
  const samples = await recording;
  return {
    ...summarizePerformanceSamples(samples),
    over50ms: samples.filter((v) => v > 50).length,
  };
}

test('compares foreground and tray idle cost with motion, desktop and bot independently enabled', async () => {
  test.setTimeout(10 * 60_000);
  expect(process.env.QUOTAWING_PRIVATE_PID).toBe('1');
  const { app, page } = await launchScenario();
  const sample = () => readRuntimeProcesses(app.process().pid!, 'linux');
  const flags = [false, true];
  const limits = budgets.platforms['linux-x64'];
  try {
    for (const connected of flags) {
      await control(app, 'connect', connected);
      for (const messaging of flags) {
        expect(await control(app, 'messaging', messaging)).toBe(messaging ? 'connected' : 'off');
        for (const reduced of flags) {
          await page.emulateMedia({ reducedMotion: reduced ? 'reduce' : 'no-preference' });
          for (const hidden of flags) {
            await app.evaluate(({ BrowserWindow }, hide) => {
              const win = BrowserWindow.getAllWindows()[0]!;
              if (hide) win.hide();
              else win.show();
            }, hidden);
            await expect
              .poll(() => page.evaluate(() => document.documentElement.hasAttribute('data-hidden')))
              .toBe(hidden);
            const frame = hidden ? null : await frames(page);
            if (hidden)
              await expect.poll(() => page.evaluate(() => document.getAnimations().length)).toBe(0);
            await wait(2000);
            let last = sample();
            const cpu = [];
            for (let i = 0; i < 20; i++) {
              await wait(1000);
              const current = sample();
              cpu.push(runtimeCpu(last, current));
              last = current;
            }
            const usage = summarizePerformanceSamples(cpu);
            const result = {
              connected,
              messaging,
              reduced,
              hidden,
              frame,
              cpu: usage,
              pss: last.pssMiB,
              rss: last.rssMiB,
            };
            console.log('MATRIX ' + JSON.stringify(result));
            expect.soft(usage.p50).toBeLessThanOrEqual(limits.idleCpuMedianPercent.absoluteCap);
            expect.soft(usage.p95).toBeLessThanOrEqual(limits.idleCpuP95Percent.absoluteCap);
            expect.soft(last.pssMiB).toBeLessThanOrEqual(budgets.memoryCapMiB);
          }
        }
      }
    }
  } finally {
    await closeElectronApp(app);
  }
});
