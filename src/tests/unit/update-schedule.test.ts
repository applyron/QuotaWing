import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const env = vi.hoisted(() => ({
  updates: 'off',
  active: 1,
  waiting: 0,
  backup: false,
  activation: false,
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
  readPendingCodexActivation: async () => (env.activation ? {} : null),
}));
vi.mock('@/utils/openPath', () => ({ openPathOrThrow: vi.fn() }));

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  Object.assign(env, { updates: 'off', active: 1, waiting: 0, backup: false, activation: false });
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

async function queuedInstall(lock: 'auth' | 'switch', automatic = false) {
  const { controlUpdate, startUpdateChecks } = await import('@/updates/service');
  const { runWithCodexAuthOperationLock } = await import('@/codex/codexAuthOperationLock');
  const { runWithCodexSwitchLock } = await import('@/codex/codexSwitchLock');
  const { verifyPackage } = await import('@/updates/release');
  env.updates = 'auto';
  env.active = automatic ? 0 : 1;
  env.waiting = automatic ? 0 : 1;
  controlUpdate('check');
  await vi.waitFor(() => expect(controlUpdate('status').state).toBe('ready'));

  const run = lock === 'auth' ? runWithCodexAuthOperationLock : runWithCodexSwitchLock;
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const holder = run(async () => {
    entered.resolve();
    await release.promise;
  });
  await entered.promise;
  vi.useFakeTimers();
  if (automatic) {
    startUpdateChecks(() => true, vi.fn());
    await vi.advanceTimersByTimeAsync(30000);
  } else {
    controlUpdate('install');
    await vi.advanceTimersByTimeAsync(0);
  }
  return {
    controlUpdate,
    verifyPackage,
    finish: async () => {
      release.resolve();
      await holder;
      await vi.advanceTimersByTimeAsync(0);
      vi.useRealTimers();
    },
  };
}

it.each(['auth', 'switch'] as const)(
  'keeps a single confirmed install queued through a slow %s operation',
  async (lock) => {
    const { controlUpdate, verifyPackage, finish } = await queuedInstall(lock);
    try {
      await vi.advanceTimersByTimeAsync(15000);
      expect(controlUpdate('status').state).toBe('waitingForAccount');
      controlUpdate('install');
      expect(env.confirm).toHaveBeenCalledOnce();
      expect(verifyPackage).not.toHaveBeenCalled();
      expect(env.install).not.toHaveBeenCalled();
    } finally {
      await finish();
    }
    await vi.waitFor(() => expect(env.quit).toHaveBeenCalledOnce());
    expect(verifyPackage).toHaveBeenCalledOnce();
    expect(env.install).toHaveBeenCalledOnce();
    expect(env.download).toHaveBeenCalledOnce();
  },
);

it('checks for pending activation again after waiting for account access', async () => {
  const { controlUpdate, finish } = await queuedInstall('auth');
  env.activation = true;
  await finish();
  expect(controlUpdate('status').state).toBe('busy');
  expect(env.install).not.toHaveBeenCalled();
  expect(env.quit).not.toHaveBeenCalled();
});

it('expires an abandoned account wait without installing late or redownloading', async () => {
  const { controlUpdate, finish } = await queuedInstall('auth');
  try {
    await vi.advanceTimersByTimeAsync(120001);
    expect(controlUpdate('status').state).toBe('busy');
  } finally {
    await finish();
  }
  expect(env.install).not.toHaveBeenCalled();
  controlUpdate('install');
  await vi.waitFor(() => expect(env.quit).toHaveBeenCalledOnce());
  expect(env.download).toHaveBeenCalledOnce();
});

it('defers an automatic install promptly when a status refresh holds the lock', async () => {
  const { controlUpdate, finish } = await queuedInstall('auth', true);
  try {
    await vi.advanceTimersByTimeAsync(1001);
    expect(controlUpdate('status').state).toBe('busy');
  } finally {
    await finish();
  }
  expect(env.confirm).not.toHaveBeenCalled();
  expect(env.install).not.toHaveBeenCalled();
});
