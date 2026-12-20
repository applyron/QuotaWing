import type { CodexRuntimeId, CodexInstallationStatus } from '../types';

export interface CodexRuntimeEnvironment {
  id: CodexRuntimeId;
  displayName: string;
  installation: CodexInstallationStatus;
  authFilePath: string | null;
  stateDbPath: string | null;
  storagePath: string | null;
  authLastUpdatedAt: number | null;
  extensionStateUpdatedAt: number | null;
  codexCliExecutionPath: string | null;
}

export interface CodexResolvedRuntimeSelection {
  runtimes: CodexRuntimeEnvironment[];
  activeRuntimeId: CodexRuntimeId | null;
  requiresRuntimeSelection: boolean;
}
