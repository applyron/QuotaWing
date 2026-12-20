import { expect, it, vi } from 'vitest';
import { controlUpdate, startUpdateChecks } from '@/updates/service';

const env = vi.hoisted(() => ({
  updates: 'off',
  active: 1,
  waiting: 1,
  check: vi.fn(async () => ({ version: '1.1.0', name: 'package.zip', kind: 'zip' })),
  download: vi.fn(),
  install: vi.fn(async () => true),
  quit: vi.fn(),
}));
vi.mock('electron', () => ({
  app: {
    isPackaged: true,
    once: vi.fn(),
    getPath: () => process.env.QUOTAWING_TEST_HOME,
    getVersion: () => '1.0.0',
    quit: env.quit,
  },
}));
vi.mock('@/updates/release', () => ({
  latestRelease: env.check,
  downloadPackage: env.download,
  verifyPackage: vi.fn(),
}));
vi.mock('@/updates/portable', () => ({ replacePortable: env.install }));
vi.mock('@/ipc/config/manager', () => ({ ConfigManager: { getCachedConfigOrLoad: () => env } }));
vi.mock('@/protection/backup', () => ({ portableBackup: { busy: () => false } }));
vi.mock('@/removal/service', () => ({
  getRemovalPreparationService: () => ({ getStatus: () => ({ state: 'idle' }) }),
}));
vi.mock('@/codex/desktop/service', () => ({ sharedDesktop: { summary: () => env } }));
vi.mock('@/codex/codexAdapter/pendingActivation', () => ({
  readPendingCodexActivation: async () => null,
}));
vi.mock('@/utils/openPath', () => ({ openPathOrThrow: vi.fn() }));

it('checks only when enabled, notifies once, and defers automatic installation while visible or working', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
  vi.stubGlobal('__QUOTAWING_E2E_BUILD__', false);
  const tick = () => vi.advanceTimersByTimeAsync(30000);
  try {
    let hidden = false;
    const notify = vi.fn();
    startUpdateChecks(() => hidden, notify);
    await tick();
    expect(env.check).not.toHaveBeenCalled();
    env.updates = 'notify';
    await tick();
    await vi.advanceTimersByTimeAsync(6 * 60 * 60_000);
    expect(env.check).toHaveBeenCalledTimes(2);
    expect(notify).toHaveBeenCalledExactlyOnceWith('1.1.0');
    expect(env.download).not.toHaveBeenCalled();
    env.updates = 'auto';
    await tick();
    await vi.waitFor(() => expect(controlUpdate('status').state).toBe('ready'));
    expect(env.download).toHaveBeenCalledOnce();
    hidden = true;
    await tick();
    env.active = 0;
    await tick();
    env.waiting = 0;
    hidden = false;
    await tick();
    expect(env.install).not.toHaveBeenCalled();
    hidden = true;
    await tick();
    await vi.waitFor(() => expect(env.quit).toHaveBeenCalledOnce());
    expect(env.install).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
