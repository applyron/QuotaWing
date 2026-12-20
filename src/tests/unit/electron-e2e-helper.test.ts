import { describe, expect, it, vi } from 'vitest';
import type { ElectronApplication, Page } from '@playwright/test';

vi.mock('@playwright/test', () => ({ _electron: {} }));

describe('paketlenmiş Electron pencere keşfi', () => {
  it('takılı kalan boş pencereyi atlayıp doğrulanmış renderer URL penceresini seçer', async () => {
    const { waitForPackagedFirstWindow } = await import('../e2e/helpers/electron');
    const blankTitle = vi.fn(() => new Promise<string>(() => undefined));
    const blankWindow = {
      isClosed: () => false,
      title: blankTitle,
      url: () => 'about:blank',
    } as unknown as Page;
    const rendererTitle = vi.fn(() => new Promise<string>(() => undefined));
    const rendererWindow = {
      isClosed: () => false,
      title: rendererTitle,
      url: () =>
        'file:///tmp/QuotaWing-linux-x64/resources/app/.vite/renderer/main_window/index.html',
    } as unknown as Page;
    const app = {
      firstWindow: vi.fn().mockResolvedValue(blankWindow),
      windows: () => [blankWindow, rendererWindow],
    } as unknown as ElectronApplication;

    await expect(waitForPackagedFirstWindow(app, 100)).resolves.toBe(rendererWindow);
    expect(blankTitle).not.toHaveBeenCalled();
    expect(rendererTitle).not.toHaveBeenCalled();
  });
});
