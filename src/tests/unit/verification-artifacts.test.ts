import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { writeVerificationReport } from '../../../scripts/lib/verification-report.mjs';

const directories: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const directory of directories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

describe('verification artifacts', () => {
  it('prints successful raw measurements without leaving a report file', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'quotawing-report-test-'));
    directories.push(directory);
    vi.stubEnv('QUOTAWING_TEST_ARTIFACT_DIR', directory);
    const stdout = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    const report = { samples: [10, 20], passed: true };

    expect(writeVerificationReport('performance.json', report)).toBeUndefined();
    expect(stdout).toHaveBeenCalledWith(`${JSON.stringify(report, null, 2)}\n`);
    expect(fs.readdirSync(directory)).toEqual([]);
  });

  it('keeps a failed measurement in a temporary directory for diagnosis', () => {
    vi.stubEnv('QUOTAWING_TEST_ARTIFACT_DIR', undefined);
    const report = { samples: [500], passed: false };
    const reportPath = writeVerificationReport('performance.json', report, false);
    if (!reportPath) throw new Error('Failed report was not retained');
    directories.push(path.dirname(reportPath));

    expect(
      path.dirname(reportPath).startsWith(path.join(os.tmpdir(), 'quotawing-verification-')),
    ).toBe(true);
    expect(JSON.parse(fs.readFileSync(reportPath, 'utf8'))).toEqual(report);
  });

  it.each([0, 7])(
    'cleans successful runner artifacts and preserves exit %i diagnostics',
    (exitCode) => {
      const fixtureDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'quotawing-runner-test-'));
      directories.push(fixtureDirectory);
      const entry = path.join(fixtureDirectory, 'fixture.mjs');
      fs.writeFileSync(
        entry,
        `import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
const services = process.platform === 'linux' ? execFileSync('dbus-send', ['--session', '--print-reply', '--dest=org.freedesktop.DBus', '/', 'org.freedesktop.DBus.ListActivatableNames'], {encoding: 'utf8'}) : '';
const directory = process.env.QUOTAWING_TEST_ARTIFACT_DIR;
fs.writeFileSync(path.join(directory, 'diagnostic.json'), JSON.stringify({ exitCode: ${exitCode} }));
console.log(JSON.stringify({ directory, services, starter: process.env.DBUS_STARTER_ADDRESS, desktop: process.env.XDG_CURRENT_DESKTOP, home: process.env.HOME, codex: process.env.CODEX_HOME, bus: process.env.DBUS_SESSION_BUS_ADDRESS, html: process.env.PLAYWRIGHT_HTML_OUTPUT_DIR, open: process.env.PLAYWRIGHT_HTML_OPEN, wayland: Boolean(process.env.WAYLAND_DISPLAY) }));
process.exit(${exitCode});
`,
      );
      const result = spawnSync(
        process.execPath,
        [path.resolve('scripts/run-electron-test.mjs'), entry],
        {
          cwd: fixtureDirectory,
          encoding: 'utf8',
          env: {
            ...process.env,
            DBUS_SESSION_BUS_ADDRESS: 'unix:path=/host',
            WAYLAND_DISPLAY: 'fixture',
            DBUS_STARTER_ADDRESS: 'unix:path=/host',
            XDG_CURRENT_DESKTOP: 'KDE',
          },
        },
      );
      const line = result.stdout.split('\n').find((value) => value.startsWith('{'));
      if (!line) throw new Error(`Runner fixture did not execute: ${result.stderr}`);
      const diagnostic: {
        directory: string;
        home: string;
        codex: string;
        bus: string;
        html: string;
        open: string;
        wayland: boolean;
        starter?: string;
        desktop: string;
        services: string;
      } = JSON.parse(line);
      directories.push(diagnostic.directory);

      expect(result.status).toBe(exitCode);
      expect(diagnostic.html).toBe(path.join(diagnostic.directory, 'html'));
      expect(diagnostic.open).toBe('never');
      if (process.platform === 'linux') {
        expect(diagnostic.wayland).toBe(false);
        expect(diagnostic.starter).toBeUndefined();
        expect(diagnostic.desktop).toBe('Xvfb');
        expect(diagnostic.services).not.toMatch(/org\.kde|portal|keyring|secrets/i);
        expect(diagnostic.home).toBe(path.join(diagnostic.directory, 'home'));
        expect(diagnostic.codex).toBe(path.join(diagnostic.home, '.codex'));
        expect(diagnostic.bus).toBeTruthy();
        expect(diagnostic.bus).not.toBe('unix:path=/host');
      }
      expect(fs.existsSync(diagnostic.directory)).toBe(exitCode !== 0);
      if (exitCode !== 0) {
        expect(result.stderr).toContain(diagnostic.directory);
        expect(
          JSON.parse(fs.readFileSync(path.join(diagnostic.directory, 'diagnostic.json'), 'utf8')),
        ).toEqual({ exitCode });
      }
      expect(fs.readdirSync(fixtureDirectory)).toEqual(['fixture.mjs']);
    },
  );
});
