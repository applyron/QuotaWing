import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { linuxPlatformAdapter } from '@/platform/linux';
import type { PlatformAdapterContext } from '@/platform/types';
import { windowsPlatformAdapter } from '@/platform/windows';

const roots: string[] = [];

function context(root: string): PlatformAdapterContext {
  return {
    app: {
      getName: () => 'QuotaWing',
      getLoginItemSettings: () => ({ openAtLogin: false, wasOpenedAtLogin: true }),
      setLoginItemSettings: vi.fn(),
    },
    executablePath: path.join(root, 'QuotaWing'),
    argv: ['quotawing', '--autostart'],
    environment: { PATH: path.join(root, 'bin'), LOCALAPPDATA: root, ProgramFiles: root },
    homeDirectory: root,
  };
}

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

describe('platform adaptörleri', () => {
  it('Linux autostart dosyasını özel izinle üretir ve kaldırır', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'quotawing-platform-linux-'));
    roots.push(root);
    const value = context(root);
    linuxPlatformAdapter.syncAutoStart(true, value);
    const target = path.join(root, '.config', 'autostart', 'quotawing.desktop');
    expect(fs.readFileSync(target, 'utf8')).toContain(`Exec="${value.executablePath}" --autostart`);
    if (process.platform !== 'win32') expect(fs.statSync(target).mode & 0o077).toBe(0);
    expect(linuxPlatformAdapter.isAutoStartLaunch(value)).toBe(true);
    linuxPlatformAdapter.syncAutoStart(false, value);
    expect(fs.existsSync(target)).toBe(false);
  });

  it('Windows başlangıç ayarını açar ve kapatır', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'quotawing-platform-login-'));
    roots.push(root);
    const value = context(root);
    windowsPlatformAdapter.syncAutoStart(true, value);
    windowsPlatformAdapter.syncAutoStart(false, value);
    expect(value.app.setLoginItemSettings).toHaveBeenNthCalledWith(1, {
      openAtLogin: true,
      path: value.executablePath,
      args: ['--autostart'],
    });
    expect(value.app.setLoginItemSettings).toHaveBeenNthCalledWith(2, {
      openAtLogin: false,
      path: value.executablePath,
      args: [],
    });
    expect(windowsPlatformAdapter.credentialStore).toBe('credential-manager');
  });

  it('credential store smoke hatasını başarıya çevirmez', async () => {
    await expect(
      linuxPlatformAdapter.smokeCredentialStore(async () => {
        throw new Error('KEYCHAIN_UNAVAILABLE');
      }),
    ).rejects.toThrow('KEYCHAIN_UNAVAILABLE');
  });
});
