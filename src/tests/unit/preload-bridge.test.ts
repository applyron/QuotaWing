// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
const mockExposeInMainWorld = vi.fn();
const mockOn = vi.fn();
const mockOff = vi.fn();
const mockSend = vi.fn();

vi.mock('electron', () => ({
  contextBridge: {
    exposeInMainWorld: mockExposeInMainWorld,
  },
  ipcRenderer: {
    on: mockOn,
    off: mockOff,
    send: mockSend,
  },
}));

describe('preload bridge', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.resetModules();
  });

  it('exposes the main electron bridge in all environments', async () => {
    await import('@/preload');

    expect(mockExposeInMainWorld).toHaveBeenCalledWith(
      'electron',
      expect.objectContaining({
        startOrpcServer: expect.any(Function),
        onAppAlreadyRunning: expect.any(Function),
        onOpenCodexLogin: expect.any(Function),
        onCodexMonitorUpdate: expect.any(Function),
      }),
    );
  });

  it('validates monitor updates and returns a listener cleanup function', async () => {
    await import('@/preload');

    const exposedBridge = mockExposeInMainWorld.mock.calls.find(
      ([name]) => name === 'electron',
    )?.[1] as ElectronBridge;
    const callback = vi.fn();
    const unsubscribe = exposedBridge.onCodexMonitorUpdate(callback);
    const handler = mockOn.mock.calls.find(
      ([channel]) => channel === 'codex-monitor-update',
    )?.[1] as (_event: unknown, payload: unknown) => void;

    handler({}, { outcome: 'refreshed', occurredAt: 123 });
    handler({}, { outcome: 'failed', occurredAt: 456, credential: 'must-not-cross-ipc' });
    handler({}, { outcome: 'invalid', occurredAt: 789 });

    expect(callback).toHaveBeenCalledOnce();
    expect(callback).toHaveBeenCalledWith({ outcome: 'refreshed', occurredAt: 123 });

    unsubscribe();
    expect(mockOff).toHaveBeenCalledWith('codex-monitor-update', handler);
  });

  it('does not expose a separate test-only window namespace', async () => {
    await import('@/preload');

    expect(mockExposeInMainWorld).not.toHaveBeenCalledWith('electronTest', expect.anything());
  });

  it('only exposes the application bridge methods', async () => {
    await import('@/preload');
    expect(Object.keys(mockExposeInMainWorld.mock.calls[0]![1]).sort()).toEqual([
      'changeLanguage',
      'getOrpcClientPort',
      'notifyAccounts',
      'onAppAlreadyRunning',
      'onCodexMonitorUpdate',
      'onDesktopCommand',
      'onOpenCodexLogin',
      'onPrivacy',
      'privacy',
      'publishDesktop',
      'quickShortcutAvailable',
      'startOrpcServer',
    ]);
  });
});
