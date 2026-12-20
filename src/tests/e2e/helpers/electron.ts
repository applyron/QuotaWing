import { type ElectronApplication, type Page, _electron as electron } from '@playwright/test';
import { packagedApp } from '../../../../scripts/lib/packaged-app.mts';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ChildProcess } from 'node:child_process';
const MAX_DIAGNOSTIC_CHARS = 8_000;
const CLOSE_TIMEOUT_MS = 10_000;
const FORCE_EXIT_TIMEOUT_MS = 5_000;
const MAIN_RENDERER_PATH_SUFFIX = '/.vite/renderer/main_window/index.html';
type LaunchExitState = {
  code: number | null;
  signal: NodeJS.Signals | null;
};

type LaunchDiagnostics = {
  exitState: LaunchExitState | null;
  exitPromise: Promise<LaunchExitState>;
  recentStdout: string[];
  recentStderr: string[];
};

const launchDiagnostics = new WeakMap<ElectronApplication, LaunchDiagnostics>();
const launchHomeDirectories = new WeakMap<ElectronApplication, string>();
function isPackagedRendererPage(page: Page): boolean {
  const pageUrl = page.url();
  if (!pageUrl.startsWith('file:')) {
    return false;
  }

  try {
    return new URL(pageUrl).pathname.endsWith(MAIN_RENDERER_PATH_SUFFIX);
  } catch {
    return false;
  }
}

function pushDiagnosticChunk(chunks: string[], value: string) {
  if (!value) {
    return;
  }

  chunks.push(value);
  let totalLength = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  while (totalLength > MAX_DIAGNOSTIC_CHARS && chunks.length > 1) {
    const removed = chunks.shift();
    totalLength -= removed?.length ?? 0;
  }
}

function registerLaunchDiagnostics(app: ElectronApplication, child: ChildProcess | null) {
  const recentStdout: string[] = [];
  const recentStderr: string[] = [];
  const diagnostics: LaunchDiagnostics = {
    exitState: null,
    exitPromise: Promise.resolve({ code: null, signal: null }),
    recentStdout,
    recentStderr,
  };

  if (child?.stdout) {
    child.stdout.on('data', (chunk) => {
      pushDiagnosticChunk(recentStdout, chunk.toString());
    });
  }

  if (child?.stderr) {
    child.stderr.on('data', (chunk) => {
      pushDiagnosticChunk(recentStderr, chunk.toString());
    });
  }

  diagnostics.exitPromise = new Promise<LaunchExitState>((resolve) => {
    if (!child) {
      resolve({ code: null, signal: null });
      return;
    }

    child.once('exit', (code, signal) => {
      diagnostics.exitState = { code, signal };
      resolve(diagnostics.exitState);
    });
  });

  launchDiagnostics.set(app, diagnostics);
}

function formatLaunchDiagnostics(app: ElectronApplication): string {
  const diagnostics = launchDiagnostics.get(app);
  if (!diagnostics) {
    return 'No launch diagnostics were captured.';
  }

  const sections: string[] = [];
  if (diagnostics.exitState) {
    sections.push(
      `Electron process exited before opening a window (code=${diagnostics.exitState.code}, signal=${diagnostics.exitState.signal ?? 'none'}).`,
    );
  }

  const stdout = diagnostics.recentStdout.join('').trim();
  const stderr = diagnostics.recentStderr.join('').trim();

  if (stdout) {
    sections.push(`Recent stdout:\n${stdout}`);
  }

  if (stderr) {
    sections.push(`Recent stderr:\n${stderr}`);
  }

  return sections.length > 0 ? sections.join('\n\n') : 'No child-process output was captured.';
}

export async function launchPackagedElectronApp(): Promise<ElectronApplication> {
  return await launchPackagedElectronAppWithOptions();
}

export async function waitForPackagedFirstWindow(app: ElectronApplication, timeout = 120_000) {
  const diagnostics = launchDiagnostics.get(app);
  const firstWindowPromise = app.firstWindow({ timeout });

  try {
    const firstWindow = diagnostics
      ? await Promise.race([
          firstWindowPromise,
          diagnostics.exitPromise.then(() => {
            throw new Error(formatLaunchDiagnostics(app));
          }),
        ])
      : await firstWindowPromise;
    const deadline = Date.now() + timeout;

    while (Date.now() < deadline) {
      for (const candidateWindow of [...app.windows(), firstWindow]) {
        if (candidateWindow.isClosed()) {
          continue;
        }

        if (isPackagedRendererPage(candidateWindow)) {
          return candidateWindow;
        }
      }

      if (diagnostics?.exitState) {
        throw new Error(formatLaunchDiagnostics(app));
      }

      await new Promise((resolve) => setTimeout(resolve, 100));
    }

    throw new Error(
      `Application window did not reach the packaged renderer URL within ${timeout}ms. First window URL: ${firstWindow.url()}`,
    );
  } catch (error) {
    const diagnosticText = formatLaunchDiagnostics(app);
    const baseMessage = error instanceof Error ? error.message : String(error);
    throw new Error(`${baseMessage}\n\n${diagnosticText}`, { cause: error });
  }
}

export async function launchPackagedElectronAppWithOptions({
  env = {},
  args = [],
  profile,
}: {
  env?: NodeJS.ProcessEnv;
  args?: string[];
  profile?: string;
} = {}): Promise<ElectronApplication> {
  const appInfo = packagedApp('e2e');
  const launchHome = profile ?? fs.mkdtempSync(path.join(os.tmpdir(), 'quotawing-e2e-home-'));
  const launchAppData = path.join(launchHome, 'appdata');
  fs.mkdirSync(launchAppData, { recursive: true });
  const launchEnv = Object.fromEntries(
    Object.entries({
      ...process.env,
      ...env,
      USERPROFILE: launchHome,
      CODEX_HOME: path.join(launchHome, '.codex'),
      XDG_CACHE_HOME: path.join(launchHome, '.cache'),
      XDG_DATA_HOME: path.join(launchHome, '.local', 'share'),
      HOME: launchHome,
      APPDATA: launchAppData,
      LOCALAPPDATA: launchAppData,
      XDG_CONFIG_HOME: path.join(launchHome, '.config'),
      QUOTAWING_E2E_FIXTURE: 'operational-neon-v1',
      // Fixture tarihleri, runner'ın yerel saat diliminden bağımsız olarak aynı
      // kullanıcı çıktısını ve görsel referansı üretmelidir.
      TZ: 'Europe/Istanbul',
    }).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
  );
  const launchArgs = [appInfo.main, ...args];

  const app = await electron.launch({
    args: launchArgs,
    executablePath: appInfo.executable,
    env: launchEnv,
  });

  registerLaunchDiagnostics(app, app.process());
  if (!profile) launchHomeDirectories.set(app, launchHome);
  return app;
}

export async function closeElectronApp(app?: ElectronApplication): Promise<void> {
  if (!app) {
    return;
  }

  const child = app.process();
  let closeTimeout: NodeJS.Timeout | undefined;

  try {
    await Promise.race([
      app.close(),
      new Promise<never>((_, reject) => {
        closeTimeout = setTimeout(
          () => reject(new Error(`Electron did not close within ${CLOSE_TIMEOUT_MS}ms.`)),
          CLOSE_TIMEOUT_MS,
        );
      }),
    ]);
  } catch {
    if (child && child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL');
    }

    const diagnostics = launchDiagnostics.get(app);
    if (diagnostics) {
      await Promise.race([
        diagnostics.exitPromise,
        new Promise((resolve) => setTimeout(resolve, FORCE_EXIT_TIMEOUT_MS)),
      ]);
    }
  } finally {
    if (closeTimeout) {
      clearTimeout(closeTimeout);
    }

    const launchHome = launchHomeDirectories.get(app);
    launchHomeDirectories.delete(app);
    if (launchHome) {
      fs.rmSync(launchHome, { recursive: true, force: true });
    }
  }
}
