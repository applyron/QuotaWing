import fs from 'fs';
import path from 'path';
import { getCodexCliExecutablePath } from '../../utils/paths';
import { getCodexAuthFilePath, getCodexHomePath } from '../codexAuth';
import { GLOBAL_CODEX_RUNTIME_LABEL } from './constants';
import type { CodexResolvedRuntimeSelection, CodexRuntimeEnvironment } from './types';
import type { CodexRuntimeId, CodexAvailabilityReason, CodexInstallationStatus } from '../types';

function getFileUpdatedAt(filePath: string | null): number | null {
  if (!filePath || !fs.existsSync(filePath)) {
    return null;
  }

  try {
    return fs.statSync(filePath).mtimeMs;
  } catch {
    return null;
  }
}

function getCodexCliPath(): string | null {
  const executablePath = getCodexCliExecutablePath();
  return executablePath && fs.existsSync(executablePath) ? executablePath : null;
}

function getInstallationStatusFromEnvironment(input: {
  codexCliPath: string | null;
}): CodexInstallationStatus {
  const codexCliPath = input.codexCliPath;
  const available = Boolean(codexCliPath);
  const reason: CodexAvailabilityReason = available ? 'ready' : 'codex_cli_not_found';

  return {
    platformSupported: true,
    available,
    reason,
    idePath: codexCliPath,
    ideVersion: null,
    extensionPath: null,
    extensionVersion: null,
    codexCliPath,
    extensionId: null,
  };
}

export function createGlobalCodexRuntimeEnvironment(): CodexRuntimeEnvironment {
  const codexHomePath = getCodexHomePath();
  const authFilePath = getCodexAuthFilePath(codexHomePath);
  const codexCliPath = getCodexCliPath();

  return {
    id: 'global-local',
    displayName: GLOBAL_CODEX_RUNTIME_LABEL,
    installation: getInstallationStatusFromEnvironment({ codexCliPath }),
    authFilePath,
    stateDbPath: null,
    storagePath: path.dirname(authFilePath),
    authLastUpdatedAt: getFileUpdatedAt(authFilePath),
    extensionStateUpdatedAt: null,
    codexCliExecutionPath: codexCliPath,
  };
}

function resolveCodexRuntimeSelection(
  runtimes: CodexRuntimeEnvironment[],
): CodexResolvedRuntimeSelection {
  const activeRuntime = runtimes.find((runtime) => runtime.installation.available) ?? null;

  return {
    runtimes,
    activeRuntimeId: activeRuntime?.id ?? null,
    requiresRuntimeSelection: false,
  };
}

export function getRuntimeById(
  selection: CodexResolvedRuntimeSelection,
  runtimeId: CodexRuntimeId | null,
): CodexRuntimeEnvironment | null {
  if (!runtimeId) {
    return null;
  }

  return selection.runtimes.find((runtime) => runtime.id === runtimeId) ?? null;
}

export function getActiveRuntimeOrThrow(
  selection: CodexResolvedRuntimeSelection,
): CodexRuntimeEnvironment {
  const runtime = getRuntimeById(selection, selection.activeRuntimeId);
  if (!runtime?.installation.available || !runtime.codexCliExecutionPath) {
    throw new Error('CODEX_GLOBAL_CLI_UNAVAILABLE');
  }

  return runtime;
}

export function createRuntimeSelection(): CodexResolvedRuntimeSelection {
  return resolveCodexRuntimeSelection([createGlobalCodexRuntimeEnvironment()]);
}
