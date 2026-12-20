const BACKUP_WORKER_ERROR_CODES = [
  'BACKUP_REQUEST_INVALID',
  'BACKUP_SOURCE_UNAVAILABLE',
  'BACKUP_INTEGRITY_FAILED',
  'BACKUP_OPERATION_FAILED',
  'BACKUP_WORKER_EXITED',
  'BACKUP_WORKER_RESULT_INVALID',
] as const;

export type BackupWorkerErrorCode = (typeof BACKUP_WORKER_ERROR_CODES)[number];

export type BackupWorkerRequest = {
  kind: 'create-and-prune';
  requestId: string;
  databasePath: string;
  managerRoot: string;
};

export type BackupWorkerResult =
  | {
      kind: 'completed';
      requestId: string;
      generationId: string;
      occurredAt: number;
    }
  | {
      kind: 'failed';
      requestId: string;
      code: BackupWorkerErrorCode;
      occurredAt: number;
    };

const REQUEST_ID_PATTERN = /^[A-Za-z0-9-]{1,64}$/u;
const GENERATION_ID_PATTERN = /^[A-Za-z0-9.-]{1,160}$/u;

export function isBackupWorkerRequest(value: unknown): value is BackupWorkerRequest {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<BackupWorkerRequest>;
  return (
    candidate.kind === 'create-and-prune' &&
    typeof candidate.requestId === 'string' &&
    REQUEST_ID_PATTERN.test(candidate.requestId) &&
    typeof candidate.databasePath === 'string' &&
    candidate.databasePath.length > 0 &&
    typeof candidate.managerRoot === 'string' &&
    candidate.managerRoot.length > 0
  );
}

export function isBackupWorkerResult(value: unknown): value is BackupWorkerResult {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<BackupWorkerResult> & {
    generationId?: unknown;
    code?: unknown;
  };
  if (
    typeof candidate.requestId !== 'string' ||
    !REQUEST_ID_PATTERN.test(candidate.requestId) ||
    typeof candidate.occurredAt !== 'number' ||
    !Number.isFinite(candidate.occurredAt) ||
    candidate.occurredAt < 0
  ) {
    return false;
  }
  if (candidate.kind === 'completed') {
    return (
      typeof candidate.generationId === 'string' &&
      GENERATION_ID_PATTERN.test(candidate.generationId)
    );
  }
  return (
    candidate.kind === 'failed' &&
    typeof candidate.code === 'string' &&
    (BACKUP_WORKER_ERROR_CODES as readonly string[]).includes(candidate.code)
  );
}
