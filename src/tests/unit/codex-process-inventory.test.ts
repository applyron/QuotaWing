import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  normalizeCodexProcessExecutable,
  normalizeCodexProcessPath,
  parseUnixProcessList,
  parseWindowsProcessList,
} from '@/codex/codexProcessInventory';

describe('Codex process inventory', () => {
  it('parses Unix PID, PPID, elapsed time, and command columns', () => {
    expect(
      parseUnixProcessList(
        ['101 10 5 /usr/bin/codex app-server', 'invalid process row'].join('\n'),
        1_700_000_010_000,
      ),
    ).toEqual([
      {
        pid: 101,
        ppid: 10,
        startedAt: 1_700_000_005_000,
        command: '/usr/bin/codex app-server',
      },
    ]);
  });

  it('parses Windows process timestamps and preserves tabs in command lines', () => {
    expect(
      parseWindowsProcessList(
        [
          ['202', '20', '1700000000000', 'C:\\Program Files\\Codex\\codex.exe', 'app-server'].join(
            '\t',
          ),
          ['203', '20', '', 'C:\\Program Files\\Cursor\\Cursor.exe'].join('\t'),
        ].join('\r\n'),
      ),
    ).toEqual([
      {
        pid: 202,
        ppid: 20,
        startedAt: 1_700_000_000_000,
        command: 'C:\\Program Files\\Codex\\codex.exe\tapp-server',
      },
      {
        pid: 203,
        ppid: 20,
        startedAt: null,
        command: 'C:\\Program Files\\Cursor\\Cursor.exe',
      },
    ]);
  });

  it('normalizes quoted executables and comparable paths centrally', () => {
    expect(normalizeCodexProcessExecutable('"/opt/Cursor/Cursor.exe" --new-window')).toBe('cursor');
    expect(normalizeCodexProcessExecutable('')).toBeNull();
    expect(normalizeCodexProcessPath(`/tmp/example${path.sep}`)).toBe(path.resolve('/tmp/example'));
  });
});
