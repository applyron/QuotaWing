import fs from 'fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const {
  mockEvaluateAndRepairCodexAuthFile,
  mockReadCodexAuthFile,
  mockReadCodexAuthFileStatForTrace,
  mockSummarizeCodexAuthFileForTrace,
  mockTraceCodexDiagnosticEvent,
} = vi.hoisted(() => ({
  mockEvaluateAndRepairCodexAuthFile: vi.fn(),
  mockReadCodexAuthFile: vi.fn(),
  mockReadCodexAuthFileStatForTrace: vi.fn(),
  mockSummarizeCodexAuthFileForTrace: vi.fn(),
  mockTraceCodexDiagnosticEvent: vi.fn(),
}));

vi.mock('@/codex/codexAuth', () => ({
  getCodexAuthFilePath: vi.fn(() => '/tmp/quotawing-observer/auth.json'),
  readCodexAuthFile: mockReadCodexAuthFile,
}));

vi.mock('@/codex/codexAuthGuardian', () => ({
  evaluateAndRepairCodexAuthFile: mockEvaluateAndRepairCodexAuthFile,
  readCodexAuthFileStatForTrace: mockReadCodexAuthFileStatForTrace,
  summarizeCodexAuthFileForTrace: mockSummarizeCodexAuthFileForTrace,
}));

vi.mock('@/codex/codexDiagnosticsTrace', () => ({
  traceCodexDiagnosticEvent: mockTraceCodexDiagnosticEvent,
}));

import {
  startCodexAuthFileObserver,
  stopCodexAuthFileObserver,
  shutdownCodexAuthFileObserver,
} from '@/codex/codexAuthFileObserver';

describe('Codex auth file observer', () => {
  let watchCallback: ((eventType: string, fileName: string | Buffer | null) => void) | null;
  let closeWatcher: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    watchCallback = null;
    closeWatcher = vi.fn();
    mockReadCodexAuthFile.mockReturnValue(null);
    mockReadCodexAuthFileStatForTrace.mockReturnValue({
      fileExists: false,
      size: null,
      mtimeMs: null,
    });
    mockSummarizeCodexAuthFileForTrace.mockReturnValue({ exists: false });
    mockEvaluateAndRepairCodexAuthFile.mockResolvedValue({
      status: 'no_active_account',
      authPath: '/tmp/quotawing-observer/auth.json',
      reason: 'startup',
      restored: false,
    });
    vi.spyOn(fs, 'mkdirSync').mockImplementation(() => undefined as unknown as string);
    vi.spyOn(fs, 'watch').mockImplementation(
      (_filename: fs.PathLike, listener?: fs.WatchListener<string>) => {
        watchCallback = listener
          ? (eventType, fileName) => listener(eventType as fs.WatchEventType, fileName as string)
          : null;
        return { close: closeWatcher } as unknown as fs.FSWatcher;
      },
    );
  });

  afterEach(() => {
    stopCodexAuthFileObserver();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('debounces startup snapshot and repair', async () => {
    const authPath = '/tmp/quotawing-observer/auth.json';
    startCodexAuthFileObserver(authPath);

    expect(mockEvaluateAndRepairCodexAuthFile).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(250);

    expect(mockTraceCodexDiagnosticEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        source: 'codex-auth-file',
        event: 'snapshot',
        reason: 'startup',
        authPath,
      }),
    );
    expect(mockEvaluateAndRepairCodexAuthFile).toHaveBeenCalledWith({
      authPath,
      reason: 'startup',
    });
  });

  it('debounces auth.json fs events before repair', async () => {
    const authPath = '/tmp/quotawing-observer/auth.json';
    startCodexAuthFileObserver(authPath);
    await vi.advanceTimersByTimeAsync(250);
    mockEvaluateAndRepairCodexAuthFile.mockClear();

    watchCallback?.('change', 'auth.json');
    await vi.advanceTimersByTimeAsync(249);
    expect(mockEvaluateAndRepairCodexAuthFile).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(mockEvaluateAndRepairCodexAuthFile).toHaveBeenCalledWith({
      authPath,
      reason: 'fs.change',
    });
  });

  it('clears pending startup repair when stopped', async () => {
    startCodexAuthFileObserver('/tmp/quotawing-observer/auth.json');
    stopCodexAuthFileObserver();

    await vi.advanceTimersByTimeAsync(300);

    expect(mockEvaluateAndRepairCodexAuthFile).not.toHaveBeenCalled();
    expect(closeWatcher).toHaveBeenCalled();
  });

  it('ignores queued callbacks belonging to a stopped watcher after restart', async () => {
    startCodexAuthFileObserver('/tmp/quotawing-observer/auth.json');
    const staleCallback = watchCallback;
    stopCodexAuthFileObserver();
    startCodexAuthFileObserver('/tmp/quotawing-other-observer/auth.json');
    staleCallback?.('change', 'auth.json');
    await vi.advanceTimersByTimeAsync(250);

    expect(mockEvaluateAndRepairCodexAuthFile).toHaveBeenCalledOnce();
    expect(mockEvaluateAndRepairCodexAuthFile).toHaveBeenCalledWith({
      authPath: '/tmp/quotawing-other-observer/auth.json',
      reason: 'startup',
    });
  });

  it('waits for admitted repairs and blocks new events and restarts during shutdown', async () => {
    const resume = Promise.withResolvers<void>();
    mockEvaluateAndRepairCodexAuthFile.mockReturnValue(resume.promise);
    startCodexAuthFileObserver('/tmp/quotawing-observer/auth.json');
    const callback = watchCallback;
    await vi.advanceTimersByTimeAsync(250);
    let drained = false;
    const shutdown = shutdownCodexAuthFileObserver().then(() => {
      drained = true;
    });
    callback?.('change', 'auth.json');
    startCodexAuthFileObserver('/tmp/quotawing-other-observer/auth.json');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(drained).toBe(false);
    expect(mockEvaluateAndRepairCodexAuthFile).toHaveBeenCalledOnce();

    resume.resolve();
    await shutdown;
    expect(drained).toBe(true);
    expect(closeWatcher).toHaveBeenCalledOnce();
    expect(fs.watch).toHaveBeenCalledOnce();
  });
});
