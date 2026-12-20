import os from 'os';
import path from 'path';
import { getCodexHomePath } from './codexAuth';
import { isOwnedCodexAppServerProcess } from './codexAppServerProcessRegistry';
import { hashCodexTraceValue, traceCodexDiagnosticEvent } from './codexDiagnosticsTrace';
import {
  QUOTAWING_TEMP_PREFIX,
  CODEX_EDITOR_EXECUTABLE_NAMES,
  listCodexProcessInventory,
  normalizeCodexProcessExecutable,
  normalizeCodexProcessPath,
  readLinuxProcessCodexHome,
} from './codexProcessInventory';
import { logger } from '../utils/logger';
import { createAdaptiveProcessObserverScheduler } from './adaptiveProcessObserverScheduler';

const SAFE_COMMAND_MARKERS = [
  'app-server',
  'login',
  'logout',
  'auth',
  'compact',
  'resume',
  'exec',
  'doctor',
  'mcp',
  'review',
  'apply',
  'openai.chatgpt',
  'extensionhost',
  'extension-host',
  'copilot',
];
export interface ObservedCodexExternalProcess {
  pid: number;
  ppid: number | null;
  startedAt: number | null;
  command: string;
  codexHome: string | null | undefined;
}

interface CodexExternalProcessSnapshot {
  key: string;
  pid: number;
  ppid: number | null;
  startedAt: number | null;
  executable: string | null;
  kind: string;
  commandHash: string | null;
  commandMarkers: string[];
  codexHome: string | null;
  codexHomeKind: string;
  codexHomeHash: string | null;
}

let previousSnapshots = new Map<string, CodexExternalProcessSnapshot>();
const observerScheduler = createAdaptiveProcessObserverScheduler({
  poll: pollCodexExternalProcesses,
});
let observerStarted = false;
let observerClosed = false;

function isEditorExecutable(executable: string | null): boolean {
  return executable ? CODEX_EDITOR_EXECUTABLE_NAMES.has(executable) : false;
}

function isPotentialCodexExternalProcess(command: string): boolean {
  const normalizedCommand = command.toLowerCase();
  const executable = normalizeCodexProcessExecutable(command);
  return (
    executable === 'codex' ||
    isEditorExecutable(executable) ||
    (normalizedCommand.includes('codex') && normalizedCommand.includes('app-server')) ||
    normalizedCommand.includes('openai.chatgpt') ||
    normalizedCommand.includes('.vscode/extensions/openai') ||
    normalizedCommand.includes('/vscode/extensions/openai') ||
    normalizedCommand.includes('--type=extensionhost') ||
    normalizedCommand.includes('--type=extension-host')
  );
}

function classifyCodexHome(codexHome: string | null | undefined): string {
  if (typeof codexHome === 'undefined') {
    return 'unknown';
  }

  if (codexHome === null || codexHome.trim().length === 0) {
    return 'default-global';
  }

  const normalized = normalizeCodexProcessPath(codexHome);
  const defaultGlobal = normalizeCodexProcessPath(getCodexHomePath());
  if (normalized === defaultGlobal) {
    return 'global';
  }

  const tmpDir = normalizeCodexProcessPath(os.tmpdir());
  const baseName = path.basename(normalized);
  if (
    normalized.startsWith(`${tmpDir}${path.sep}${QUOTAWING_TEMP_PREFIX}`) ||
    baseName.startsWith(QUOTAWING_TEMP_PREFIX)
  ) {
    return 'quotawing-temp';
  }

  return 'custom';
}

function classifyProcessKind(input: {
  command: string;
  executable: string | null;
  codexHomeKind: string;
}): string {
  const normalizedCommand = input.command.toLowerCase();
  if (normalizedCommand.includes('app-server') && normalizedCommand.includes('codex')) {
    return input.codexHomeKind === 'quotawing-temp'
      ? 'quotawing-app-server'
      : 'external-app-server';
  }

  if (input.executable === 'codex') {
    return 'terminal-cli';
  }

  if (
    normalizedCommand.includes('openai.chatgpt') ||
    normalizedCommand.includes('.vscode/extensions/openai') ||
    normalizedCommand.includes('/vscode/extensions/openai')
  ) {
    return 'codex-extension';
  }

  if (isEditorExecutable(input.executable)) {
    return 'editor';
  }

  if (
    normalizedCommand.includes('--type=extensionhost') ||
    normalizedCommand.includes('--type=extension-host')
  ) {
    return 'extension-host';
  }

  return 'unknown';
}

function getCommandMarkers(command: string): string[] {
  const normalizedCommand = command.toLowerCase();
  return SAFE_COMMAND_MARKERS.filter((marker) => normalizedCommand.includes(marker.toLowerCase()));
}

function getSnapshotKey(snapshot: Omit<CodexExternalProcessSnapshot, 'key'>): string {
  return [
    snapshot.pid,
    snapshot.ppid ?? 'unknown-parent',
    snapshot.startedAt ?? 'unknown-start',
    snapshot.commandHash ?? 'unknown-command',
  ].join(':');
}

export function summarizeCodexExternalProcess(
  processInfo: ObservedCodexExternalProcess,
): CodexExternalProcessSnapshot {
  const executable = normalizeCodexProcessExecutable(processInfo.command);
  const commandHash = hashCodexTraceValue(processInfo.command);
  const codexHomeKind = classifyCodexHome(processInfo.codexHome);
  const snapshot = {
    pid: processInfo.pid,
    ppid: processInfo.ppid,
    startedAt: processInfo.startedAt,
    executable,
    kind: classifyProcessKind({
      command: processInfo.command,
      executable,
      codexHomeKind,
    }),
    commandHash,
    commandMarkers: getCommandMarkers(processInfo.command),
    codexHome: typeof processInfo.codexHome === 'string' ? processInfo.codexHome : null,
    codexHomeKind,
    codexHomeHash: hashCodexTraceValue(processInfo.codexHome ?? null),
  };

  return {
    ...snapshot,
    key: getSnapshotKey(snapshot),
  };
}

export function diffCodexExternalProcessSnapshots(
  previous: Map<string, CodexExternalProcessSnapshot>,
  next: Map<string, CodexExternalProcessSnapshot>,
): {
  started: CodexExternalProcessSnapshot[];
  exited: CodexExternalProcessSnapshot[];
} {
  return {
    started: Array.from(next.values()).filter((snapshot) => !previous.has(snapshot.key)),
    exited: Array.from(previous.values()).filter((snapshot) => !next.has(snapshot.key)),
  };
}

async function listCodexExternalProcesses(): Promise<ObservedCodexExternalProcess[]> {
  const baseProcesses = (await listCodexProcessInventory()).filter((processInfo) =>
    isPotentialCodexExternalProcess(processInfo.command),
  );
  const observed: ObservedCodexExternalProcess[] = [];

  for (const processInfo of baseProcesses) {
    if (processInfo.pid === process.pid || isOwnedCodexAppServerProcess(processInfo.pid)) {
      continue;
    }

    const codexHome = await readLinuxProcessCodexHome(processInfo.pid);
    if (classifyCodexHome(codexHome) === 'quotawing-temp') {
      continue;
    }

    observed.push({
      ...processInfo,
      codexHome,
    });
  }

  return observed;
}

async function pollCodexExternalProcesses(): Promise<void> {
  try {
    const processes = await listCodexExternalProcesses();
    const nextSnapshots = new Map(
      processes.map((processInfo) => {
        const snapshot = summarizeCodexExternalProcess(processInfo);
        return [snapshot.key, snapshot];
      }),
    );
    const diff = diffCodexExternalProcessSnapshots(previousSnapshots, nextSnapshots);

    for (const snapshot of diff.started) {
      traceCodexDiagnosticEvent({
        source: 'codex-external-process',
        event: 'process_start',
        ...snapshot,
      });
    }

    for (const snapshot of diff.exited) {
      traceCodexDiagnosticEvent({
        source: 'codex-external-process',
        event: 'process_exit',
        ...snapshot,
      });
    }

    previousSnapshots = nextSnapshots;
  } catch (error) {
    logger.warn('Failed to observe external Codex processes', error);
    traceCodexDiagnosticEvent({
      source: 'codex-external-process',
      event: 'observer_error',
      errorMessage: error instanceof Error ? error.message : String(error),
    });
  }
}

export function startCodexExternalProcessObserver(options: { visible?: boolean } = {}): void {
  if (observerClosed) return;
  stopCodexExternalProcessObserver();
  previousSnapshots = new Map();
  observerStarted = true;
  traceCodexDiagnosticEvent({
    source: 'codex-external-process',
    event: 'observer_start',
    visibleIntervalMs: 30_000,
    hiddenIntervalMs: 5 * 60_000,
  });
  observerScheduler.start({ visible: options.visible });
}

export function setCodexExternalProcessObserverVisible(visible: boolean): void {
  observerScheduler.setVisible(visible);
}

export function notifyCodexExternalProcessObserverFocus(): void {
  observerScheduler.focus();
}

export function stopCodexExternalProcessObserver(): void {
  observerScheduler.stop();
  if (!observerStarted) return;
  observerStarted = false;
  previousSnapshots = new Map();
  traceCodexDiagnosticEvent({
    source: 'codex-external-process',
    event: 'observer_stop',
  });
}

export async function shutdownCodexExternalProcessObserver(): Promise<void> {
  observerClosed = true;
  stopCodexExternalProcessObserver();
  await observerScheduler.shutdown();
  previousSnapshots = new Map();
}
