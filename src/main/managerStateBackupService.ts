import { randomUUID } from 'node:crypto';
import { ServiceHealthRegistry } from '@/services/ServiceHealthRegistry';
import {
  isBackupWorkerResult,
  type BackupWorkerErrorCode,
  type BackupWorkerRequest,
} from '@/codex/codexStore/backupWorkerProtocol';

type BackupUtilityProcess = {
  postMessage(message: unknown): void;
  kill(): boolean;
  once(event: 'message', listener: (message: unknown) => void): unknown;
  once(event: 'exit', listener: (code: number) => void): unknown;
  once(event: 'error', listener: () => void): unknown;
};

type BackupHealth = {
  getItem(id: 'config'): { state: string };
  markReady(id: 'config', message: string | null): unknown;
  markDegraded(id: 'config', message: string): unknown;
};

type BackupSnapshot = {
  state: 'idle' | 'running' | 'ready' | 'degraded';
  generationId: string | null;
  errorCode: BackupWorkerErrorCode | null;
  updatedAt: number | null;
};

type ActiveBackup = {
  child: BackupUtilityProcess;
  requestId: string;
  resultReceived: boolean;
  settled: Promise<void>;
  resolveSettled: () => void;
};

export class ManagerStateBackupService {
  private active: ActiveBackup | null = null;
  private acceptingWork = true;
  private configDegradedByBackup = false;
  private snapshot: BackupSnapshot = {
    state: 'idle',
    generationId: null,
    errorCode: null,
    updatedAt: null,
  };

  constructor(
    private readonly dependencies: {
      fork: (workerPath: string) => BackupUtilityProcess;
      workerPath: string;
      health?: BackupHealth;
      logger: { info: (message: string) => void; warn: (message: string) => void };
      createRequestId?: () => string;
    },
  ) {}

  start(input: { databasePath: string; managerRoot: string }): boolean {
    if (!this.acceptingWork || this.active) return false;
    const requestId = (this.dependencies.createRequestId ?? randomUUID)();
    const child = this.dependencies.fork(this.dependencies.workerPath);
    let resolveSettled: () => void = () => undefined;
    const settled = new Promise<void>((resolve) => {
      resolveSettled = resolve;
    });
    const active: ActiveBackup = {
      child,
      requestId,
      resultReceived: false,
      settled,
      resolveSettled,
    };
    this.active = active;
    this.snapshot = {
      state: 'running',
      generationId: null,
      errorCode: null,
      updatedAt: Date.now(),
    };

    child.once('message', (message) => this.handleResult(active, message));
    child.once('error', () => this.fail(active, 'BACKUP_OPERATION_FAILED', Date.now()));
    child.once('exit', () => {
      if (!active.resultReceived) {
        this.fail(active, 'BACKUP_WORKER_EXITED', Date.now());
      }
      if (this.active === active) this.active = null;
      active.resolveSettled();
    });

    const request: BackupWorkerRequest = {
      kind: 'create-and-prune',
      requestId,
      databasePath: input.databasePath,
      managerRoot: input.managerRoot,
    };
    child.postMessage(request);
    this.dependencies.logger.info('Background database backup worker started.');
    return true;
  }

  getSnapshot(): BackupSnapshot {
    return { ...this.snapshot };
  }

  isRunning(): boolean {
    return this.active !== null;
  }

  async shutdown(graceMs = 5_000): Promise<void> {
    this.acceptingWork = false;
    const active = this.active;
    if (!active) return;

    let timedOut = false;
    let timeout: NodeJS.Timeout | undefined;
    await Promise.race([
      active.settled,
      new Promise<void>((resolve) => {
        timeout = setTimeout(() => {
          timedOut = true;
          resolve();
        }, graceMs);
      }),
    ]);
    if (timeout) clearTimeout(timeout);
    if (timedOut && this.active === active) {
      active.child.kill();
      await active.settled;
    }
  }

  forceStop(): void {
    this.acceptingWork = false;
    this.active?.child.kill();
  }

  private handleResult(active: ActiveBackup, message: unknown): void {
    if (this.active !== active || active.resultReceived) return;
    if (!isBackupWorkerResult(message) || message.requestId !== active.requestId) {
      this.fail(active, 'BACKUP_WORKER_RESULT_INVALID', Date.now());
      return;
    }

    if (message.kind === 'failed') {
      this.fail(active, message.code, message.occurredAt);
      return;
    }

    active.resultReceived = true;
    this.snapshot = {
      state: 'ready',
      generationId: message.generationId,
      errorCode: null,
      updatedAt: message.occurredAt,
    };
    if (this.configDegradedByBackup) {
      this.dependencies.health?.markReady('config', null);
      this.configDegradedByBackup = false;
    }
    this.dependencies.logger.info('Background database backup completed.');
  }

  private fail(active: ActiveBackup, code: BackupWorkerErrorCode, occurredAt: number): void {
    if (this.active !== active || active.resultReceived) return;
    active.resultReceived = true;
    this.snapshot = {
      state: 'degraded',
      generationId: null,
      errorCode: code,
      updatedAt: occurredAt,
    };
    const health = this.dependencies.health ?? ServiceHealthRegistry;
    if (health.getItem('config').state === 'ready') {
      health.markDegraded('config', 'Background database backup failed.');
      this.configDegradedByBackup = true;
    }
    this.dependencies.logger.warn(`Background database backup failed (${code}).`);
  }
}
