import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  collectProductionSmokeFileDiagnostics,
  readStartupState,
  createProductionSmokeEnvironment,
  resolveProductionLaunchArguments,
  waitForRuntimePidsToExit,
} from '../../../scripts/lib/production-smoke-client.mjs';

describe('production smoke client platform launch', () => {
  it('only accepts a loaded renderer and startup from this process', () => {
    const log = 'Startup complete pid=15 tray=true background=true services=config,security';
    expect(readStartupState(log, 15)).toBeNull();
    const loaded = log + '\nPage finished loading successfully';
    expect(readStartupState(loaded, 16)).toBeNull();
    expect(readStartupState(loaded, 15)).toMatchObject({ trayInitialized: true, cleanupRuns: 0 });
    expect(readStartupState(loaded + '\nApplication cleanup started', 15)?.cleanupRuns).toBe(1);
  });

  it('allows no-sandbox only for explicitly opted-in Linux CI smoke runs', () => {
    expect(
      resolveProductionLaunchArguments({
        platform: 'linux',
        env: { CI: 'true', QUOTAWING_PRODUCTION_SMOKE_NO_SANDBOX: '1' },
      }),
    ).toEqual(['--no-sandbox']);
    expect(
      resolveProductionLaunchArguments({
        platform: 'linux',
        env: { CI: 'false', QUOTAWING_PRODUCTION_SMOKE_NO_SANDBOX: '1' },
      }),
    ).toEqual([]);
    expect(
      resolveProductionLaunchArguments({
        platform: 'win32',
        env: { CI: 'true', QUOTAWING_PRODUCTION_SMOKE_NO_SANDBOX: '1' },
      }),
    ).toEqual([]);
  });

  it('isolates Windows home resolution inside the owned smoke directory', () => {
    const environment = createProductionSmokeEnvironment({
      platform: 'win32',
      baseEnvironment: { PATH: 'runner-path', USERPROFILE: 'C:\\host-user' },
      launchHome: 'C:\\smoke-home',
      appData: 'C:\\smoke-home\\appdata',
    });

    expect(environment).toMatchObject({
      PATH: 'runner-path',
      HOME: 'C:\\smoke-home',
      USERPROFILE: 'C:\\smoke-home',
      APPDATA: 'C:\\smoke-home\\appdata',
      LOCALAPPDATA: 'C:\\smoke-home\\appdata',
    });
  });

  it('keeps a bounded application log diagnostic when GUI stdout is unavailable', () => {
    const launchHome = fs.mkdtempSync(path.join(os.tmpdir(), 'quotawing-smoke-diagnostics-'));
    const logDirectory = path.join(launchHome, '.quotawing');
    fs.mkdirSync(logDirectory);
    fs.writeFileSync(path.join(logDirectory, 'app-2026-08-05.log'), `start\n${'x'.repeat(9000)}`);

    const diagnostic = collectProductionSmokeFileDiagnostics(launchHome);

    expect(diagnostic).toContain('app-log:');
    expect(diagnostic).toContain('x'.repeat(100));
    expect(diagnostic.length).toBeLessThanOrEqual(8_100);
    fs.rmSync(launchHome, { recursive: true, force: true });
  });

  it('waits within the shutdown budget for runtime processes to drain', async () => {
    let now = 0;
    let checks = 0;

    await expect(
      waitForRuntimePidsToExit({
        runtimePids: [41],
        platform: 'linux',
        timeoutMs: 500,
        pollIntervalMs: 100,
        now: () => now,
        sleep: async (milliseconds) => {
          now += milliseconds;
        },
        isPidRunningFn: () => {
          checks += 1;
          return checks < 3;
        },
      }),
    ).resolves.toEqual([]);
    expect(checks).toBe(3);
  });
});
