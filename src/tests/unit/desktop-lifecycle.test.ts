import { afterEach, describe, expect, it, vi } from 'vitest';
import { SharedDesktop } from '../../codex/desktop/service';

const state = vi.hoisted(() => ({
  installed: true,
  desktops: [] as number[],
  shared: false,
  launch: vi.fn(async () => {}),
  close: vi.fn(),
  opened: vi.fn(),
  reads: vi.fn(),
  emit: undefined as undefined | ((event: { method: string; params?: unknown }) => void),
  disconnect: undefined as undefined | (() => void),
}));
vi.mock('../../codex/desktop/linux', () => ({
  detectDesktop: async () => (state.installed ? { desktop: '/app', version: 'cli' } : null),
  runningDesktops: () => state.desktops,
  runtimeDirectory: () => '/run',
}));
vi.mock('../../codex/desktop/launch', () => ({
  launchDesktop: state.launch,
  findEndpoint: () => (state.shared ? { instance: 'instance', address: 'address' } : null),
}));
vi.mock('../../codex/codexAuth', () => ({ getCodexHomePath: () => process.cwd() }));
vi.mock('../../codex/desktop/session', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../codex/desktop/session')>();
  return {
    ...original,
    DesktopConnection: class {
      constructor(_address: string, emit: typeof state.emit, close: typeof state.disconnect) {
        state.emit = emit;
        state.disconnect = close;
      }
      async open(check: () => Promise<boolean>) {
        if (!(await check())) throw Error();
        state.opened();
        state.emit?.({ method: 'account/updated' });
        return process.cwd();
      }
      async request(method: string) {
        if (method === 'account/read') return { account: { type: 'chatgpt' }, userId: 'me' };
        if (method === 'account/rateLimits/read') {
          state.reads();
          return {
            accountId: 'workspace',
            rateLimits: {
              limitId: 'codex',
              primary: { usedPercent: 94, resetsAt: Date.now() + 3600000, windowDurationMins: 300 },
            },
          };
        }
        return { data: [] };
      }
      close() {
        state.close();
      }
    },
  };
});
describe.skipIf(process.platform !== 'linux')('desktop lifecycle', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
    state.installed = true;
    state.desktops = [];
    state.shared = false;
  });
  it('does not launch on wake, disconnect, a normal desktop, or a second click', async () => {
    vi.useFakeTimers();
    const service = new SharedDesktop();
    service.setEnabled(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(service.summary().state).toBe('ready');
    state.desktops = [1];
    await service.launch();
    expect(service.summary().state).toBe('external');
    expect(state.launch).not.toHaveBeenCalled();
    state.desktops = [];
    await Promise.all([service.launch(), service.launch()]);
    expect(state.launch).toHaveBeenCalledTimes(1);
    state.shared = true;
    state.desktops = [2];
    await vi.advanceTimersByTimeAsync(1000);
    expect(service.summary().state).toBe('connected');
    state.emit?.({ method: 'account/updated' });
    expect(service.summary().state).toBe('checking');
    await vi.advanceTimersByTimeAsync(200);
    expect(service.summary().state).toBe('connected');
    expect(state.opened).toHaveBeenCalledTimes(1);
    service.resume();
    await vi.advanceTimersByTimeAsync(250);
    expect(state.opened).toHaveBeenCalledTimes(2);
    state.disconnect?.();
    await vi.advanceTimersByTimeAsync(1000);
    expect(state.opened).toHaveBeenCalledTimes(3);
    service.setEnabled(false);
    service.resume();
    await vi.advanceTimersByTimeAsync(60000);
    expect(service.summary().state).toBe('disabled');
    expect(state.launch).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });
  it('publishes events without a window, combines refreshes and reads again on wake and reconnect', async () => {
    vi.useFakeTimers();
    const service = new SharedDesktop();
    const sink = vi.fn(async () => {});
    service.onQuota = sink;
    state.shared = true;
    const reset = Date.now() + 3600000;
    service.setEnabled(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(state.reads).toHaveBeenCalledTimes(1);
    state.emit?.({
      method: 'account/rateLimits/updated',
      params: {
        rateLimits: {
          limitId: 'codex',
          primary: { usedPercent: 95, resetsAt: reset, windowDurationMins: 300 },
        },
      },
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(sink).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(59999);
    expect(state.reads).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.now() + 2);
    expect(
      await Promise.all([service.hasRecentQuota(() => true), service.hasRecentQuota(() => true)]),
    ).toEqual([true, true]);
    expect(state.reads).toHaveBeenCalledTimes(2);
    service.resume();
    await vi.advanceTimersByTimeAsync(200);
    state.disconnect?.();
    await vi.advanceTimersByTimeAsync(1000);
    expect(state.reads).toHaveBeenCalledTimes(4);
    service.setEnabled(false);
  });
  it('rechecks the system installation after disabling and re-enabling', async () => {
    vi.useFakeTimers();
    const service = new SharedDesktop();
    state.installed = false;
    service.setEnabled(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(service.summary().state).toBe('unavailable');
    service.setEnabled(false);
    state.installed = true;
    service.setEnabled(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(service.summary().state).toBe('ready');
    service.setEnabled(false);
  });
});
