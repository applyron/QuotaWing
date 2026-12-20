import { createManagerStateBackup } from './backupManager';
import {
  isBackupWorkerRequest,
  type BackupWorkerErrorCode,
  type BackupWorkerResult,
} from './backupWorkerProtocol';

function mapBackupError(error: unknown): BackupWorkerErrorCode {
  const message = error instanceof Error ? error.message : '';
  if (message.includes('ENOENT') || message.includes('BACKUP_FILE_NOT_REGULAR')) {
    return 'BACKUP_SOURCE_UNAVAILABLE';
  }
  if (
    message.includes('QUICK_CHECK') ||
    message.includes('DIGEST') ||
    message.includes('MANIFEST') ||
    message.includes('PERMISSIONS')
  ) {
    return 'BACKUP_INTEGRITY_FAILED';
  }
  return 'BACKUP_OPERATION_FAILED';
}

const parentPort = process.parentPort;
if (!parentPort) {
  process.exit(1);
} else {
  parentPort.once('message', ({ data }) => {
    const occurredAt = Date.now();
    let result: BackupWorkerResult;
    if (!isBackupWorkerRequest(data)) {
      result = {
        kind: 'failed',
        requestId: 'invalid-request',
        code: 'BACKUP_REQUEST_INVALID',
        occurredAt,
      };
    } else {
      try {
        const manifest = createManagerStateBackup({
          databasePath: data.databasePath,
          managerRoot: data.managerRoot,
        });
        result = {
          kind: 'completed',
          requestId: data.requestId,
          generationId: manifest.generationId,
          occurredAt: Date.now(),
        };
      } catch (error) {
        result = {
          kind: 'failed',
          requestId: data.requestId,
          code: mapBackupError(error),
          occurredAt: Date.now(),
        };
      }
    }

    parentPort.postMessage(result);
    setImmediate(() => process.exit(result.kind === 'completed' ? 0 : 1));
  });
}
