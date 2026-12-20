import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import {
  readRuntimePids,
  readRuntimeProcesses,
  requestGracefulQuit,
  runtimeCpu,
} from './runtime-processes.mjs';
import os from 'node:os';
import path from 'node:path';
import { packagedApp } from './packaged-app.mts';

const STARTUP_TIMEOUT_MS = 120_000;
const EXIT_TIMEOUT_MS = 15_000;
const MAX_DIAGNOSTIC_CHARS = 8_000;

export function resolveProductionLaunchArguments({ platform, env = process.env }) {
  return platform === 'linux' &&
    env.CI === 'true' &&
    env.QUOTAWING_PRODUCTION_SMOKE_NO_SANDBOX === '1'
    ? ['--no-sandbox']
    : [];
}

export function createProductionSmokeEnvironment({
  platform,
  baseEnvironment = process.env,
  launchHome,
  appData,
}) {
  return Object.fromEntries(
    Object.entries({
      ...baseEnvironment,
      HOME: launchHome,
      ...(platform === 'win32' ? { USERPROFILE: launchHome } : {}),
      APPDATA: appData,
      LOCALAPPDATA: appData,
      XDG_CONFIG_HOME: path.join(launchHome, '.config'),
      CODEX_HOME: path.join(launchHome, '.codex'),
      XDG_DATA_HOME: path.join(launchHome, '.local', 'share'),
      XDG_CACHE_HOME: path.join(launchHome, '.cache'),
    }).filter((entry) => typeof entry[1] === 'string'),
  );
}

function appendDiagnostic(current, chunk) {
  const next = `${current}${chunk.toString()}`;
  return next.length > MAX_DIAGNOSTIC_CHARS ? next.slice(-MAX_DIAGNOSTIC_CHARS) : next;
}

export function collectProductionSmokeFileDiagnostics(launchHome) {
  try {
    const logDirectory = path.join(launchHome, '.quotawing');
    if (!fs.existsSync(logDirectory)) return '';
    const latestLog = fs
      .readdirSync(logDirectory, { withFileTypes: true })
      .filter((entry) => entry.isFile() && /^app-.+\.log$/u.test(entry.name))
      .map((entry) => path.join(logDirectory, entry.name))
      .sort((left, right) => fs.statSync(right).mtimeMs - fs.statSync(left).mtimeMs)[0];
    if (!latestLog) return '';
    const content = fs.readFileSync(latestLog, 'utf8');
    return `app-log:\n${content.slice(-MAX_DIAGNOSTIC_CHARS)}`;
  } catch (error) {
    return `app-log-unavailable:${error instanceof Error ? error.message : String(error)}`;
  }
}

export function readStartupState(log, pid) {
  const start = log.match(
    /Startup complete pid=(\d+) tray=(true|false) background=(true|false) services=([a-z_,0-9-]+)/u,
  );
  if (!start || Number(start[1]) !== pid || !log.includes('Page finished loading successfully'))
    return null;
  return {
    trayInitialized: start[2] === 'true',
    backgroundServicesStarted: start[3] === 'true',
    services: start[4].split(',').map((id) => ({ id })),
    cleanupRuns: log.split('Application cleanup started').length - 1,
  };
}

function isPidRunning(pid, platform) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  if (platform === 'win32') {
    const result = spawnSync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], {
      encoding: 'utf8',
    });
    return (
      result.status === 0 &&
      !/No tasks are running/i.test(result.stdout) &&
      result.stdout.includes(`"${pid}"`)
    );
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return Boolean(error && error.code === 'EPERM');
  }
}

export async function waitForRuntimePidsToExit({
  runtimePids,
  platform,
  timeoutMs = EXIT_TIMEOUT_MS,
  pollIntervalMs = 100,
  now = Date.now,
  sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
  isPidRunningFn = isPidRunning,
}) {
  const deadline = now() + timeoutMs;
  let remainingPids = runtimePids.filter((pid) => isPidRunningFn(pid, platform));
  while (remainingPids.length > 0 && now() < deadline) {
    await sleep(Math.min(pollIntervalMs, Math.max(0, deadline - now())));
    remainingPids = remainingPids.filter((pid) => isPidRunningFn(pid, platform));
  }
  return remainingPids;
}

export async function launchProductionSmokeApp({ platform, arch, launchHome, cleanupHome = true }) {
  if (platform !== process.platform || arch !== process.arch) {
    throw new Error(`PRODUCTION_SMOKE_HOST_MISMATCH:${process.platform}-${process.arch}`);
  }
  const appInfo = packagedApp('production', platform, arch);
  const ownedLaunchHome =
    launchHome ?? fs.mkdtempSync(path.join(os.tmpdir(), 'quotawing-production-home-'));
  const appData = path.join(ownedLaunchHome, 'appdata');
  fs.mkdirSync(appData, { recursive: true });
  // Do not mistake a previous warm launch's log for the current process.
  const logRoot = path.join(ownedLaunchHome, '.quotawing');
  const offsets = new Map();
  if (fs.existsSync(logRoot)) {
    for (const name of fs.readdirSync(logRoot).filter((name) => /^app-.+\.log$/u.test(name))) {
      offsets.set(name, fs.statSync(path.join(logRoot, name)).size);
    }
  }
  const readNewLog = () => {
    if (!fs.existsSync(logRoot)) return '';
    return fs
      .readdirSync(logRoot)
      .filter((name) => /^app-.+\.log$/u.test(name))
      .map((name) =>
        fs
          .readFileSync(path.join(logRoot, name))
          .subarray(offsets.get(name) ?? 0)
          .toString('utf8'),
      )
      .join('\n');
  };
  const startedAt = performance.now();
  const child = spawn(
    path.resolve(appInfo.executable),
    resolveProductionLaunchArguments({ platform }),
    {
      env: createProductionSmokeEnvironment({
        platform,
        launchHome: ownedLaunchHome,
        appData,
      }),
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  let stdout = '';
  let stderr = '';
  let exitState = null;
  child.stdout?.on('data', (chunk) => (stdout = appendDiagnostic(stdout, chunk)));
  child.stderr?.on('data', (chunk) => (stderr = appendDiagnostic(stderr, chunk)));
  const exitPromise = new Promise((resolve) => {
    child.once('exit', (code, signal) => {
      exitState = { code, signal };
      resolve(exitState);
    });
  });
  const diagnostics = () => {
    const fileDiagnostic = collectProductionSmokeFileDiagnostics(ownedLaunchHome);
    return (
      [
        exitState ? `exit=${exitState.code}, signal=${exitState.signal ?? 'none'}` : null,
        stdout.trim() ? `stdout:\n${stdout.trim()}` : null,
        stderr.trim() ? `stderr:\n${stderr.trim()}` : null,
        fileDiagnostic || null,
      ]
        .filter(Boolean)
        .join('\n\n') || 'No production smoke diagnostics.'
    );
  };
  const forceStopChild = async () => {
    if (!exitState) {
      child.kill('SIGTERM');
      await Promise.race([
        exitPromise,
        new Promise((resolve) => setTimeout(resolve, EXIT_TIMEOUT_MS)),
      ]);
    }
    if (!exitState) {
      child.kill('SIGKILL');
      await exitPromise;
    }
  };
  const cleanupRuntimeFiles = () => {
    if (cleanupHome) fs.rmSync(ownedLaunchHome, { recursive: true, force: true });
  };

  const pids = new Set();
  // Sandboxed Electron children can expose their PID but deny access to smaps_rollup.
  const trackProcesses = () => {
    const current = readRuntimePids(child.pid, platform);
    for (const pid of current) pids.add(pid);
    return current;
  };
  let previous;
  const metrics = () => {
    const current = readRuntimeProcesses(child.pid, platform);
    for (const pid of current.cpu.keys()) pids.add(pid);
    const cpuPercent = previous ? runtimeCpu(previous, current) : 0;
    previous = current;
    return {
      runtimePids: [...current.cpu.keys()],
      processCount: current.cpu.size,
      rssMiB: current.rssMiB,
      pssMiB: current.pssMiB,
      cpuPercent,
    };
  };
  let snapshot;
  let startupMs;
  try {
    const deadline = Date.now() + STARTUP_TIMEOUT_MS;
    while (Date.now() < deadline) {
      if (exitState) throw new Error(diagnostics());
      const state = readStartupState(readNewLog(), child.pid);
      if (state) {
        startupMs = performance.now() - startedAt;
        snapshot = {
          ...state,
          asar: fs.existsSync(path.join(appInfo.resourcesDir, 'app.asar')),
          runtimePids: trackProcesses(),
        };
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (!snapshot) throw new Error(`PRODUCTION_SMOKE_STARTUP_TIMEOUT\n${diagnostics()}`);
  } catch (error) {
    await forceStopChild();
    cleanupRuntimeFiles();
    throw error;
  }

  return {
    child,
    launchHome: ownedLaunchHome,
    startupMs,
    initialSnapshot: snapshot,
    metrics,
    diagnostics,
    quit: async () => {
      if (exitState) throw new Error(diagnostics());
      trackProcesses();
      const runtimePids = [...pids];
      requestGracefulQuit(child, platform);
      let timer;
      try {
        await Promise.race([
          exitPromise,
          new Promise((_, reject) => {
            timer = setTimeout(
              () => reject(new Error('PRODUCTION_SMOKE_EXIT_TIMEOUT')),
              EXIT_TIMEOUT_MS,
            );
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
      if (exitState?.code !== 0 || exitState.signal !== null) {
        throw new Error(`PRODUCTION_SMOKE_EXIT_INVALID\n${diagnostics()}`);
      }
      if (readStartupState(readNewLog(), child.pid)?.cleanupRuns !== 1)
        throw new Error('PRODUCTION_SMOKE_CLEANUP_INVALID');
      const remainingPids = await waitForRuntimePidsToExit({ runtimePids, platform });
      if (remainingPids.length > 0) {
        throw new Error(`PRODUCTION_SMOKE_PROCESSES_REMAIN:${remainingPids.join(',')}`);
      }
      cleanupRuntimeFiles();
      return { exitCode: exitState.code, runtimePids, remainingPids };
    },
    forceClose: async () => {
      await forceStopChild();
      cleanupRuntimeFiles();
    },
  };
}

export { writeVerificationReport as writeReport } from './verification-report.mjs';
