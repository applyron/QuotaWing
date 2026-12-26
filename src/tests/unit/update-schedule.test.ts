import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const env = vi.hoisted(() => ({
  updates: 'off',
  active: 1,
  waiting: 0,
  backup: false,
  confirm: vi.fn(async () => ({ response: 0 })),
  check: vi.fn(async () => ({ version: '1.1.0', name: 'package.zip', kind: 'zip' })),
  download: vi.fn(),
  install: vi.fn(
    async (_root: string, _file: string, _relaunch: () => void, canInstall: () => boolean) =>
      canInstall(),
  ),
  quit: vi.fn(),
}));
vi.mock('electron', () => ({
  dialog: { showMessageBox: env.confirm },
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
vi.mock('@/protection/backup', () => ({ portableBackup: { busy: () => env.backup } }));
vi.mock('@/removal/service', () => ({
  getRemovalPreparationService: () => ({ getStatus: () => ({ state: 'idle' }) }),
}));
vi.mock('@/codex/desktop/service', () => ({ sharedDesktop: { summary: () => env } }));
vi.mock('@/codex/codexAdapter/pendingActivation', () => ({
  readPendingCodexActivation: async () => null,
}));
vi.mock('@/utils/openPath', () => ({ openPathOrThrow: vi.fn() }));

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  Object.assign(env, { updates: 'off', active: 1, waiting: 0, backup: false });
  vi.stubGlobal('__QUOTAWING_E2E_BUILD__', false);
});
afterEach(() => vi.unstubAllGlobals());

it('allows a confirmed manual install during Codex work but still waits for a backup', async () => {
  const { controlUpdate } = await import('@/updates/service');
  env.updates = 'auto';
  env.waiting = 1;
  env.backup = true;
  controlUpdate('check');
  await vi.waitFor(() => expect(controlUpdate('status').state).toBe('ready'));
  controlUpdate('install');
  await vi.waitFor(() => expect(controlUpdate('status').state).toBe('busy'));
  expect(env.install).not.toHaveBeenCalled();
  env.backup = false;
  controlUpdate('install');
  await vi.waitFor(() => expect(env.quit).toHaveBeenCalledOnce());
  expect(env.confirm).toHaveBeenCalledTimes(2);
  expect(env.download).toHaveBeenCalledOnce();
  expect(env.install).toHaveBeenCalledOnce();
});

it('checks only when enabled, notifies once, and defers automatic installation while visible or working', async () => {
  const { controlUpdate, startUpdateChecks } = await import('@/updates/service');
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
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
    expect(controlUpdate('status').state).toBe('ready');
    env.active = 0;
    env.waiting = 1;
    await tick();
    expect(controlUpdate('status').state).toBe('ready');
    env.waiting = 0;
    hidden = false;
    await tick();
    expect(env.install).not.toHaveBeenCalled();
    hidden = true;
    await tick();
    await vi.waitFor(() => expect(env.quit).toHaveBeenCalledOnce());
    expect(env.install).toHaveBeenCalledOnce();
    expect(env.confirm).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});
