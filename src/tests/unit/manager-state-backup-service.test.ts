import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { ManagerStateBackupService } from '@/main/managerStateBackupService';

class FakeUtilityProcess extends EventEmitter {
  postMessage = vi.fn();
  kill = vi.fn(() => {
    this.emit('exit', 0);
    return true;
  });
}

function createService(child: FakeUtilityProcess) {
  const health = {
    getItem: vi.fn(() => ({ state: 'ready' })),
    markReady: vi.fn(),
    markDegraded: vi.fn(),
  };
  const service = new ManagerStateBackupService({
    fork: vi.fn(() => child),
    workerPath: '/bundle/backup-worker.js',
    health,
    logger: { info: vi.fn(), warn: vi.fn() },
    createRequestId: () => 'request-1',
  });
  return { health, service };
}

describe('ManagerStateBackupService', () => {
  it('starts one worker and accepts only its matching bounded completion result', () => {
    const child = new FakeUtilityProcess();
    const { health, service } = createService(child);

    expect(service.start({ databasePath: '/state/codex.db', managerRoot: '/state' })).toBe(true);
    expect(service.start({ databasePath: '/state/codex.db', managerRoot: '/state' })).toBe(false);
    expect(child.postMessage).toHaveBeenCalledWith({
      kind: 'create-and-prune',
      requestId: 'request-1',
      databasePath: '/state/codex.db',
      managerRoot: '/state',
    });

    child.emit('message', {
      kind: 'completed',
      requestId: 'request-1',
      generationId: '2026-08-04.safe',
      occurredAt: 1000,
    });
    child.emit('exit', 0);

    expect(health.markDegraded).not.toHaveBeenCalled();
    expect(service.getSnapshot()).toMatchObject({
      state: 'ready',
      generationId: '2026-08-04.safe',
    });
  });

  it('degrades local state health on a bounded worker failure without exposing raw errors', () => {
    const child = new FakeUtilityProcess();
    const { health, service } = createService(child);
    service.start({ databasePath: '/state/codex.db', managerRoot: '/state' });

    child.emit('message', {
      kind: 'failed',
      requestId: 'request-1',
      code: 'BACKUP_OPERATION_FAILED',
      occurredAt: 1000,
    });
    child.emit('exit', 1);

    expect(health.markDegraded).toHaveBeenCalledWith(
      'config',
      'Background database backup failed.',
    );
    expect(service.getSnapshot()).toEqual({
      state: 'degraded',
      generationId: null,
      errorCode: 'BACKUP_OPERATION_FAILED',
      updatedAt: 1000,
    });
  });

  it('waits five seconds before terminating an unfinished worker during shutdown', async () => {
    vi.useFakeTimers();
    const child = new FakeUtilityProcess();
    const { service } = createService(child);
    service.start({ databasePath: '/state/codex.db', managerRoot: '/state' });

    const shutdown = service.shutdown(5_000);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(child.kill).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await shutdown;

    expect(child.kill).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });
});
