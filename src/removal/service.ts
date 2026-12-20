import fs from 'node:fs/promises';
import { preflightDeletionTargets, verifyDeletionTarget } from './deletionTargets';

export type RemovalMode = 'preserve' | 'delete_all';
type RemovalState = 'idle' | 'preparing' | 'prepared' | 'failed';
type RemovalErrorCode =
  | 'confirmation_required'
  | 'preflight_failed'
  | 'work_shutdown_failed'
  | 'credential_delete_failed'
  | 'cleanup_failed'
  | 'restart_required';

export interface RemovalStatus {
  schemaVersion: 2;
  state: RemovalState;
  mode: RemovalMode | null;
  dataDeleted: boolean;
  credentialsDeleted: boolean;
  dataCleanup: 'not_started' | 'partial' | 'complete';
  restartRequired: boolean;
  errorCode: RemovalErrorCode | null;
}

interface RemovalServiceDependencies {
  quiesceWork(): Promise<void>;
  disableAutoStart(): Promise<void>;
  removeManagerCredentials(): Promise<void>;
  closeDatabase(): void;
  closeLogs(): Promise<void>;
  dataPaths: readonly string[];
  scheduleQuit(mode: RemovalMode): void;
}

const CONFIRMATIONS = new Set(['TÜM VERİLERİ SİL', 'DELETE ALL DATA']);

export class RemovalPreparationService {
  private status: RemovalStatus = {
    schemaVersion: 2,
    state: 'idle',
    mode: null,
    dataDeleted: false,
    credentialsDeleted: false,
    dataCleanup: 'not_started',
    restartRequired: false,
    errorCode: null,
  };
  private operation: Promise<RemovalStatus> | null = null;
  private failureCode: RemovalErrorCode = 'cleanup_failed';
  private autoStartDisabled = false;

  constructor(private readonly dependencies: RemovalServiceDependencies) {}

  getStatus(): RemovalStatus {
    return structuredClone(this.status);
  }

  prepare(input: { mode?: RemovalMode; confirmation?: string }): Promise<RemovalStatus> {
    if (this.operation) return this.operation;
    if (this.status.state === 'prepared') return Promise.resolve(this.getStatus());
    const mode = input.mode ?? 'preserve';
    if (this.status.restartRequired && this.status.mode !== mode) {
      return Promise.resolve({ ...this.getStatus(), errorCode: 'restart_required' });
    }
    if (mode === 'delete_all' && !CONFIRMATIONS.has(input.confirmation?.trim() ?? '')) {
      this.status = { ...this.status, state: 'failed', mode, errorCode: 'confirmation_required' };
      return Promise.resolve(this.getStatus());
    }
    this.status = { ...this.status, state: 'preparing', mode, errorCode: null };
    this.operation = this.execute(mode)
      .catch(() => {
        this.status.state = 'failed';
        this.status.errorCode = this.failureCode;
        return this.getStatus();
      })
      .finally(() => {
        this.operation = null;
      });
    return this.operation;
  }

  private async execute(mode: RemovalMode): Promise<RemovalStatus> {
    this.failureCode = 'preflight_failed';
    const targets =
      mode === 'delete_all' ? await preflightDeletionTargets(this.dependencies.dataPaths) : [];
    this.failureCode = 'work_shutdown_failed';
    this.status.restartRequired = true;
    await this.dependencies.quiesceWork();
    if (!this.autoStartDisabled) {
      await this.dependencies.disableAutoStart();
      this.autoStartDisabled = true;
    }
    if (mode === 'delete_all') {
      this.failureCode = 'preflight_failed';
      for (const target of targets) await verifyDeletionTarget(target);
      this.failureCode = 'credential_delete_failed';
      await this.dependencies.removeManagerCredentials();
      this.status.credentialsDeleted = true;
      this.failureCode = 'cleanup_failed';
      this.dependencies.closeDatabase();
      await this.dependencies.closeLogs();
      for (const target of targets) {
        await verifyDeletionTarget(target);
        this.status.dataCleanup = 'partial';
        await fs.rm(target.path, { recursive: true, force: true });
      }
      for (const target of targets) {
        try {
          await fs.lstat(target.path);
        } catch (error) {
          if (error instanceof Error && 'code' in error && error.code === 'ENOENT') continue;
          throw error;
        }
        throw new Error('REMOVAL_TARGET_RECREATED');
      }
      this.status.dataDeleted = true;
      this.status.dataCleanup = 'complete';
    }
    this.status.state = 'prepared';
    this.status.errorCode = null;
    this.dependencies.scheduleQuit(mode);
    return this.getStatus();
  }
}

let service: RemovalPreparationService | null = null;

export function registerRemovalPreparationService(value: RemovalPreparationService): void {
  service = value;
}

export function getRemovalPreparationService(): RemovalPreparationService {
  if (!service) throw new Error('REMOVAL_SERVICE_UNAVAILABLE');
  return service;
}
