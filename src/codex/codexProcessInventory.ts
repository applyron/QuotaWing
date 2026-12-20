import fs from 'fs/promises';
import { execFile } from 'child_process';
import path from 'path';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);

export const QUOTAWING_TEMP_PREFIX = 'quotawing-';
export const CODEX_EDITOR_EXECUTABLE_NAMES = new Set([
  'code',
  'code-insiders',
  'codium',
  'cursor',
  'windsurf',
]);

const WINDOWS_PROCESS_QUERY =
  'Get-CimInstance Win32_Process | ForEach-Object { $startedAt = if ($_.CreationDate) { ([DateTimeOffset]$_.CreationDate.ToUniversalTime()).ToUnixTimeMilliseconds() } else { \'\'; }; "$($_.ProcessId)`t$($_.ParentProcessId)`t$startedAt`t$($_.CommandLine)" }';

export interface CodexProcessInventoryEntry {
  pid: number;
  ppid: number | null;
  startedAt: number | null;
  command: string;
}

export function normalizeCodexProcessPath(value: string): string {
  return path.resolve(value).replace(/[\\/]+$/, '');
}

export function normalizeCodexProcessExecutable(command: string): string | null {
  const match = /^(?:"([^"]+)"|'([^']+)'|(\S+))/.exec(command.trim());
  const executable = match?.[1] ?? match?.[2] ?? match?.[3] ?? '';
  if (!executable) {
    return null;
  }

  return (executable.replaceAll('\\', '/').split('/').at(-1) ?? '')
    .toLowerCase()
    .replace(/\.exe$/, '');
}

export function parseUnixProcessList(
  stdout: string,
  now = Date.now(),
): CodexProcessInventoryEntry[] {
  return stdout
    .split('\n')
    .map((line) => {
      const match = /^(\d+)\s+(\d+)\s+(\d+)\s+(.+)$/.exec(line.trim());
      if (!match) {
        return null;
      }

      const pid = Number(match[1]);
      const ppid = Number(match[2]);
      const elapsedSeconds = Number(match[3]);
      return {
        pid,
        ppid: Number.isFinite(ppid) ? ppid : null,
        startedAt: Number.isFinite(elapsedSeconds) ? now - elapsedSeconds * 1000 : null,
        command: match[4] ?? '',
      };
    })
    .filter((entry): entry is CodexProcessInventoryEntry => entry !== null);
}

export function parseWindowsProcessList(stdout: string): CodexProcessInventoryEntry[] {
  return stdout
    .split('\n')
    .map((line) => {
      const columns = line.replace(/\r$/, '').split('\t');
      if (columns.length < 4) {
        return null;
      }

      const pid = Number(columns[0]);
      const ppid = Number(columns[1]);
      const startedAt = Number(columns[2]);
      if (!Number.isFinite(pid) || pid <= 0) {
        return null;
      }

      return {
        pid,
        ppid: Number.isFinite(ppid) ? ppid : null,
        startedAt: Number.isFinite(startedAt) && startedAt > 0 ? startedAt : null,
        command: columns.slice(3).join('\t').trim(),
      };
    })
    .filter((entry): entry is CodexProcessInventoryEntry => entry !== null);
}

export async function listCodexProcessInventory(): Promise<CodexProcessInventoryEntry[]> {
  if (process.platform === 'win32') {
    const { stdout } = await execFileAsync('powershell.exe', [
      '-NoProfile',
      '-Command',
      WINDOWS_PROCESS_QUERY,
    ]);
    return parseWindowsProcessList(stdout);
  }

  const { stdout } = await execFileAsync('ps', [
    '-A',
    '-o',
    'pid=',
    '-o',
    'ppid=',
    '-o',
    'etimes=',
    '-o',
    'args=',
  ]);
  return parseUnixProcessList(stdout);
}

export async function readLinuxProcessCodexHome(pid: number): Promise<string | null | undefined> {
  if (process.platform !== 'linux') {
    return undefined;
  }

  try {
    const environment = await fs.readFile(`/proc/${pid}/environ`, 'utf8');
    const codexHomeEntry = environment.split('\0').find((entry) => entry.startsWith('CODEX_HOME='));
    if (codexHomeEntry) return codexHomeEntry.slice('CODEX_HOME='.length);
    const home = environment
      .split('\0')
      .find((e) => e.startsWith('HOME='))
      ?.slice(5);
    return home && path.isAbsolute(home) ? path.join(home, '.codex') : null;
  } catch {
    return undefined;
  }
}
