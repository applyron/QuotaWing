import { expect, type ElectronApplication } from '@playwright/test';
import { launchPackagedElectronAppWithOptions, waitForPackagedFirstWindow } from './electron';
import type { Scenario } from '../../acceptance/packaged/scenario';

export async function launchScenario(profile?: string) {
  const app = await launchPackagedElectronAppWithOptions({
    profile,
    env: {
      QUOTAWING_E2E_RESILIENCE: '1',
      CODEX_CLI_PATH: '/usr/bin/true',
    },
  });
  const page = await waitForPackagedFirstWindow(app);
  await expect(page.getByTestId('dashboard-active-account')).toBeVisible();
  await expect.poll(() => app.evaluate(({ app }) => 'resilienceFixture' in app)).toBe(true);
  return { app, page };
}

export function control<T extends keyof Scenario>(
  instance: ElectronApplication,
  method: T,
  ...args: Parameters<Scenario[T]>
) {
  return instance.evaluate(
    ({ app }, input) => {
      const fixture = (app as Electron.App & { resilienceFixture: Scenario }).resilienceFixture;
      const call = fixture[input.method] as (...args: unknown[]) => unknown;
      return call(...input.args);
    },
    { method, args },
  ) as Promise<Awaited<ReturnType<Scenario[T]>>>;
}
