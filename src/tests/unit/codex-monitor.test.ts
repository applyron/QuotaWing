import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockGetCurrentStatus, mockRefreshActiveCodexAccount, mockRefreshAllCodexAccounts } =
  vi.hoisted(() => ({
    mockGetCurrentStatus: vi.fn(),
    mockRefreshActiveCodexAccount: vi.fn(),
    mockRefreshAllCodexAccounts: vi.fn(),
  }));

vi.mock('../../codex/service', () => ({
  CodexService: {
    getCurrentStatus: mockGetCurrentStatus,
    refreshActiveCodexAccount: mockRefreshActiveCodexAccount,
    refreshAllCodexAccounts: mockRefreshAllCodexAccounts,
  },
}));

vi.mock('../../utils/logger', () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

import { logger } from '../../utils/logger';
import { CodexMonitorService } from '../../services/CodexMonitorService';
import { ServiceHealthRegistry } from '../../services/ServiceHealthRegistry';

describe('CodexMonitorService', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.useFakeTimers();
    vi.clearAllMocks();
    CodexMonitorService.resetStateForTesting();
    ServiceHealthRegistry.resetForTesting();
    mockGetCurrentStatus.mockResolvedValue({
      installation: {
        available: true,
      },
    });
    mockRefreshActiveCodexAccount.mockResolvedValue(null);
    mockRefreshAllCodexAccounts.mockResolvedValue([]);
  });

  afterEach(() => {
    CodexMonitorService.stop();
    vi.useRealTimers();
  });

  it('starts with an immediate poll and repeats every 5 minutes', async () => {
    const pollSpy = vi.spyOn(CodexMonitorService, 'poll').mockResolvedValue(undefined);

    CodexMonitorService.start();
    expect(pollSpy).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1000 * 60 * 5);
    expect(pollSpy).toHaveBeenCalledTimes(2);
  });

  it('remains starting until the first successful poll completes', async () => {
    let resolveStatus!: (value: { installation: { available: boolean } }) => void;
    mockGetCurrentStatus.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveStatus = resolve;
        }),
    );

    CodexMonitorService.start();

    expect(ServiceHealthRegistry.getItem('codex_monitor').state).toBe('starting');

    resolveStatus({ installation: { available: true } });
    await vi.runAllTicks();
    await Promise.resolve();
    await Promise.resolve();

    expect(ServiceHealthRegistry.getItem('codex_monitor').state).toBe('ready');
  });

  it('refreshes Codex status and the full account pool on the first poll', async () => {
    await CodexMonitorService.poll();

    expect(mockGetCurrentStatus).toHaveBeenCalledWith({
      refresh: true,
    });
    expect(mockRefreshAllCodexAccounts).toHaveBeenCalledWith({
      background: true,
      refreshStaleTokens: true,
      allowActiveBusyTempProbe: true,
    });
    expect(mockRefreshActiveCodexAccount).not.toHaveBeenCalled();
  });

  it('refreshes the full account pool on every successful scheduler poll', async () => {
    await CodexMonitorService.poll();
    mockRefreshAllCodexAccounts.mockClear();

    vi.setSystemTime(Date.now() + 1000 * 60 * 5);
    await CodexMonitorService.poll();

    expect(mockRefreshAllCodexAccounts).toHaveBeenCalledWith({
      background: true,
      refreshStaleTokens: true,
      allowActiveBusyTempProbe: true,
    });
    expect(mockRefreshActiveCodexAccount).not.toHaveBeenCalled();
  });

  it('publishes a credential-free update after a successful monitor refresh', async () => {
    const publishUpdate = vi.fn();

    CodexMonitorService.start(publishUpdate);
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    expect(publishUpdate).toHaveBeenCalledWith({
      outcome: 'refreshed',
      occurredAt: expect.any(Number),
    });
    expect(Object.keys(publishUpdate.mock.calls[0][0]).sort()).toEqual(['occurredAt', 'outcome']);
  });

  it('skips account refresh when global Codex is unavailable', async () => {
    mockGetCurrentStatus.mockResolvedValue({
      installation: {
        available: false,
      },
    });

    await CodexMonitorService.poll();

    expect(mockRefreshActiveCodexAccount).not.toHaveBeenCalled();
    expect(mockRefreshAllCodexAccounts).not.toHaveBeenCalled();
    expect(ServiceHealthRegistry.getItem('codex_monitor').state).toBe('unsupported');
  });

  it('does not postpone or repeat full pool refreshes on focus', async () => {
    const clearIntervalSpy = vi.spyOn(global, 'clearInterval');
    const setIntervalSpy = vi.spyOn(global, 'setInterval');
    const pollSpy = vi.spyOn(CodexMonitorService, 'poll').mockResolvedValue(undefined);

    CodexMonitorService.start();
    vi.setSystemTime(Date.now() + 20000);

    await CodexMonitorService.handleAppFocus();

    expect(pollSpy).toHaveBeenCalledTimes(2);
    expect(pollSpy).toHaveBeenLastCalledWith(false);
    expect(clearIntervalSpy).not.toHaveBeenCalled();
    expect(setIntervalSpy).toHaveBeenCalledTimes(1);
  });

  it('keeps the five-minute schedule across focus changes and promotes an overlapping focus probe once', async () => {
    CodexMonitorService.start();
    await vi.advanceTimersByTimeAsync(20_000);
    await CodexMonitorService.handleAppFocus();
    expect(mockRefreshAllCodexAccounts).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(279_000);
    const probe = Promise.withResolvers<{ installation: { available: boolean } }>();
    mockGetCurrentStatus.mockReturnValueOnce(probe.promise);
    const focused = CodexMonitorService.handleAppFocus();
    await vi.advanceTimersByTimeAsync(1_000);
    probe.resolve({ installation: { available: true } });
    await focused;
    expect(mockRefreshAllCodexAccounts).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(300_000);
    expect(mockRefreshAllCodexAccounts).toHaveBeenCalledTimes(3);
  });

  it('does not trigger a focus poll while debounce is active', async () => {
    const pollSpy = vi.spyOn(CodexMonitorService, 'poll').mockResolvedValue(undefined);

    CodexMonitorService.start();
    vi.setSystemTime(Date.now() + 1000);

    await CodexMonitorService.handleAppFocus();

    expect(pollSpy).toHaveBeenCalledTimes(1);
    expect(logger.info).toHaveBeenCalledWith(expect.stringContaining('debounce active'));
  });

  it('drains an admitted refresh and permanently closes focus, timer and direct polling', async () => {
    const started = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    mockRefreshAllCodexAccounts.mockImplementation(async () => {
      started.resolve();
      await resume.promise;
      return [];
    });
    CodexMonitorService.start();
    await started.promise;
    let drained = false;
    const shutdown = CodexMonitorService.shutdown().then(() => {
      drained = true;
    });

    CodexMonitorService.start();
    await CodexMonitorService.poll();
    vi.setSystemTime(Date.now() + 20_000);
    await CodexMonitorService.handleAppFocus();
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(drained).toBe(false);
    expect(mockRefreshAllCodexAccounts).toHaveBeenCalledOnce();

    resume.resolve();
    await shutdown;
    expect(drained).toBe(true);
    expect(ServiceHealthRegistry.getItem('codex_monitor').state).toBe('idle');
    await CodexMonitorService.poll();
    expect(mockGetCurrentStatus).toHaveBeenCalledOnce();
  });
});
