import fs from 'fs';
import path from 'path';
import { getCodexAuthFilePath, readCodexAuthFile } from './codexAuth';
import {
  evaluateAndRepairCodexAuthFile,
  readCodexAuthFileStatForTrace,
  summarizeCodexAuthFileForTrace,
} from './codexAuthGuardian';
import { traceCodexDiagnosticEvent } from './codexDiagnosticsTrace';

let activeWatcher: fs.FSWatcher | null = null;
let pendingSnapshotTimer: NodeJS.Timeout | null = null;
let observerGeneration = 0;
let acceptingWork = true;
const activeRepairs = new Set<Promise<void>>();

function traceAuthSnapshot(authPath: string, reason: string): void {
  traceCodexDiagnosticEvent({
    source: 'codex-auth-file',
    event: 'snapshot',
    reason,
    authPath,
    ...readCodexAuthFileStatForTrace(authPath),
    authSummary: summarizeCodexAuthFileForTrace(readCodexAuthFile(authPath)),
  });
}

async function traceAuthSnapshotAndRepair(authPath: string, reason: string): Promise<void> {
  traceAuthSnapshot(authPath, reason);
  await evaluateAndRepairCodexAuthFile({ authPath, reason }).catch((error) => {
    traceCodexDiagnosticEvent({
      source: 'codex-auth-file',
      event: 'repair_failed',
      reason,
      authPath,
      errorMessage: error instanceof Error ? error.message : String(error),
    });
  });
}

function scheduleAuthSnapshot(authPath: string, reason: string): void {
  if (!acceptingWork) return;
  const generation = observerGeneration;
  if (pendingSnapshotTimer) {
    clearTimeout(pendingSnapshotTimer);
  }

  pendingSnapshotTimer = setTimeout(() => {
    pendingSnapshotTimer = null;
    if (!acceptingWork || generation !== observerGeneration) return;
    const operation = traceAuthSnapshotAndRepair(authPath, reason);
    activeRepairs.add(operation);
    void operation.then(
      () => activeRepairs.delete(operation),
      () => activeRepairs.delete(operation),
    );
  }, 250);
}

export function startCodexAuthFileObserver(authPath = getCodexAuthFilePath()): void {
  if (!acceptingWork) return;
  stopCodexAuthFileObserver();
  const generation = observerGeneration;

  const authDir = path.dirname(authPath);
  traceCodexDiagnosticEvent({
    source: 'codex-auth-file',
    event: 'observer_start',
    authPath,
    authDir,
  });
  scheduleAuthSnapshot(authPath, 'startup');

  try {
    fs.mkdirSync(authDir, { recursive: true });
    activeWatcher = fs.watch(authDir, (eventType, fileName) => {
      if (!acceptingWork || generation !== observerGeneration) return;
      if (fileName && fileName.toString() !== path.basename(authPath)) {
        return;
      }

      traceCodexDiagnosticEvent({
        source: 'codex-auth-file',
        event: 'fs_event',
        authPath,
        eventType,
        fileName: fileName?.toString() ?? null,
      });
      scheduleAuthSnapshot(authPath, `fs.${eventType}`);
    });
  } catch (error) {
    traceCodexDiagnosticEvent({
      source: 'codex-auth-file',
      event: 'observer_error',
      authPath,
      errorMessage: error instanceof Error ? error.message : String(error),
    });
  }
}

export function stopCodexAuthFileObserver(): void {
  observerGeneration += 1;
  if (pendingSnapshotTimer) {
    clearTimeout(pendingSnapshotTimer);
    pendingSnapshotTimer = null;
  }

  if (activeWatcher) {
    activeWatcher.close();
    activeWatcher = null;
    traceCodexDiagnosticEvent({
      source: 'codex-auth-file',
      event: 'observer_stop',
    });
  }
}

export async function shutdownCodexAuthFileObserver(): Promise<void> {
  acceptingWork = false;
  stopCodexAuthFileObserver();
  await Promise.allSettled([...activeRepairs]);
}
