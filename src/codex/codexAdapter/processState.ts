import { realpathSync } from 'node:fs';
import os from 'os';
import path from 'path';

import { getCodexHomePath } from '../codexAuth';
import { isOwnedCodexAppServerProcess } from '../codexAppServerProcessRegistry';
import {
  QUOTAWING_TEMP_PREFIX,
  CODEX_EDITOR_EXECUTABLE_NAMES,
  listCodexProcessInventory,
  normalizeCodexProcessExecutable,
  normalizeCodexProcessPath,
  readLinuxProcessCodexHome,
  type CodexProcessInventoryEntry,
} from '../codexProcessInventory';
import { logger } from '../../utils/logger';
import type { CodexAppServerProcessFingerprint, CodexAppServerProcessKind } from '../types';

const AI_AGENT_EXECUTABLE_NAMES = new Set(['codex']);
const AI_AGENT_COMMAND_MARKERS = [
  'copilot-agent',
  'copilot-node-agent',
  'github.copilot',
  'github-copilot',
  'openai.chatgpt',
];
export interface ExternalCodexRuntimeState {
  isBusy: boolean;
  blockers: CodexAppServerProcessFingerprint[];
  inspectionFailed: boolean;
}

/**
 * Gözlenen tüm Codex süreçlerinin kullanıcının kendi editör pencerelerine ait
 * olup olmadığını söyler. Editör açıkken Codex eklentisi, kullanıcı hiçbir iş
 * çalıştırmasa bile `app-server` sürecini ayakta tutar; bu yüzden süreç varlığı
 * tek başına "meşgul" anlamına gelmez. Editör soyunda olmayan bağımsız Codex
 * süreçleri, farklı CODEX_HOME kullananlar ve kimliği belirsiz süreçler
 * kapsam dışıdır.
 */
export function isCodexRuntimeStateOwnedByUserEditors(state: ExternalCodexRuntimeState): boolean {
  if (state.inspectionFailed) return false;
  if (state.blockers.length === 0) return !state.isBusy;

  const byPid = new Map(state.blockers.map((blocker) => [blocker.pid, blocker]));
  const isEditorDescendant = (blocker: CodexAppServerProcessFingerprint): boolean => {
    const visited = new Set<number>();
    let current: CodexAppServerProcessFingerprint | undefined = blocker;
    while (current && !visited.has(current.pid)) {
      visited.add(current.pid);
      if (current.kind === 'editor' || current.kind === 'vscode-extension') return true;
      current = current.ppid === null ? undefined : byPid.get(current.ppid);
    }
    return false;
  };

  return state.blockers.every((blocker) => {
    if (blocker.kind === 'custom-home' || blocker.kind === 'unknown') {
      return false;
    }
    return isEditorDescendant(blocker);
  });
}

function isQuotaWingTemporaryCodexHome(codexHome: string | null): boolean {
  if (!codexHome) {
    return false;
  }

  const normalized = normalizeCodexProcessPath(codexHome);
  const tmpDir = normalizeCodexProcessPath(os.tmpdir());
  return normalized.startsWith(`${tmpDir}${path.sep}${QUOTAWING_TEMP_PREFIX}`);
}

function isCodexAppServerCommand(normalizedCommand: string): boolean {
  return normalizedCommand.includes('app-server') && normalizedCommand.includes('codex');
}

function isKnownOpenAiExtensionCommand(normalizedCommand: string): boolean {
  return (
    normalizedCommand.includes('openai.chatgpt') ||
    normalizedCommand.includes('.vscode/extensions/openai') ||
    normalizedCommand.includes('/vscode/extensions/openai')
  );
}

function isKnownEditorCommand(command: string, normalizedCommand: string): boolean {
  const executableName = normalizeCodexProcessExecutable(command);
  return (
    (executableName !== null && CODEX_EDITOR_EXECUTABLE_NAMES.has(executableName)) ||
    normalizedCommand.includes('visual studio code.app') ||
    normalizedCommand.includes('cursor.app') ||
    normalizedCommand.includes('windsurf.app')
  );
}

function isKnownAiAgentCommand(command: string, normalizedCommand: string): boolean {
  const executableName = normalizeCodexProcessExecutable(command);
  return (
    (executableName !== null && AI_AGENT_EXECUTABLE_NAMES.has(executableName)) ||
    AI_AGENT_COMMAND_MARKERS.some((marker) => normalizedCommand.includes(marker)) ||
    normalizedCommand.includes('--type=extensionhost') ||
    normalizedCommand.includes('--type=extension-host')
  );
}

function isPotentialCodexBlockingProcess(command: string): boolean {
  const normalizedCommand = command.toLowerCase();
  return (
    isCodexAppServerCommand(normalizedCommand) ||
    isKnownOpenAiExtensionCommand(normalizedCommand) ||
    isKnownEditorCommand(command, normalizedCommand) ||
    isKnownAiAgentCommand(command, normalizedCommand)
  );
}

function getProcessKind(input: {
  command: string;
  codexHome: string | null | undefined;
  globalCodexHome: string;
}): CodexAppServerProcessKind {
  const normalizedCommand = input.command.toLowerCase();
  if (isKnownOpenAiExtensionCommand(normalizedCommand)) {
    return 'vscode-extension';
  }

  if (isKnownEditorCommand(input.command, normalizedCommand)) {
    return 'editor';
  }

  if (
    isKnownAiAgentCommand(input.command, normalizedCommand) &&
    !isCodexAppServerCommand(normalizedCommand)
  ) {
    return 'ai-agent';
  }

  if (typeof input.codexHome === 'string' && input.codexHome.trim()) {
    return normalizeCodexProcessPath(input.codexHome) === input.globalCodexHome
      ? 'global'
      : 'custom-home';
  }

  return input.codexHome === null ? 'global' : 'unknown';
}

function toFingerprint(input: {
  processInfo: CodexProcessInventoryEntry;
  codexHome: string | null | undefined;
  kind: CodexAppServerProcessKind;
}): CodexAppServerProcessFingerprint {
  return {
    pid: input.processInfo.pid,
    ppid: input.processInfo.ppid,
    startedAt: input.processInfo.startedAt,
    command: input.processInfo.command,
    codexHome: typeof input.codexHome === 'string' ? input.codexHome : null,
    kind: input.kind,
  };
}

export function getCodexProcessFingerprintKey(
  processInfo: CodexAppServerProcessFingerprint,
): string {
  return [
    processInfo.kind,
    processInfo.pid,
    processInfo.ppid ?? 'unknown-parent',
    processInfo.startedAt ?? 'unknown-start',
  ].join(':');
}

export async function getExternalGlobalCodexRuntimeState(input?: {
  globalCodexHomePath?: string | null;
}): Promise<ExternalCodexRuntimeState> {
  const globalCodexHome = normalizeCodexProcessPath(
    input?.globalCodexHomePath ?? getCodexHomePath(),
  );

  try {
    const processes = await listCodexProcessInventory();
    const processesByPid = new Map(processes.map((processInfo) => [processInfo.pid, processInfo]));
    const blockers: CodexAppServerProcessFingerprint[] = [];

    for (const processInfo of processes) {
      if (!isPotentialCodexBlockingProcess(processInfo.command)) {
        continue;
      }
      let current: CodexProcessInventoryEntry | undefined = processInfo;
      const visited = new Set<number>();
      let managerOwned = false;
      while (current && !visited.has(current.pid)) {
        visited.add(current.pid);
        if (current.pid === process.pid || isOwnedCodexAppServerProcess(current.pid)) {
          managerOwned = true;
          break;
        }
        current = current.ppid === null ? undefined : processesByPid.get(current.ppid);
      }
      if (managerOwned) {
        continue;
      }

      let codexHome = await readLinuxProcessCodexHome(processInfo.pid);
      if (isQuotaWingTemporaryCodexHome(codexHome ?? null)) {
        continue;
      }

      // A desktop's separate execution server can use the default home.
      // Compare real directories before excluding a different Linux profile.
      if (
        process.platform === 'linux' &&
        codexHome &&
        path.isAbsolute(codexHome) &&
        normalizeCodexProcessExecutable(processInfo.command) === 'codex' &&
        normalizeCodexProcessPath(codexHome) !== globalCodexHome
      ) {
        try {
          if (realpathSync.native(codexHome) !== realpathSync.native(globalCodexHome)) continue;
        } catch {
          /* Missing profile remains a blocker. */
        }
        codexHome = globalCodexHome;
      }
      const kind = getProcessKind({
        command: processInfo.command,
        codexHome,
        globalCodexHome,
      });
      if (kind === 'custom-home') {
        continue;
      }

      blockers.push(toFingerprint({ processInfo, codexHome, kind }));
    }

    return {
      isBusy: blockers.length > 0,
      blockers,
      inspectionFailed: false,
    };
  } catch (error) {
    logger.warn(
      'Failed to inspect Codex/IDE blocker processes; assuming global Codex is busy',
      error,
    );
    return {
      isBusy: true,
      blockers: [],
      inspectionFailed: true,
    };
  }
}
