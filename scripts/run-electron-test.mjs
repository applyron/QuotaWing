import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const [entry, ...args] = process.argv.slice(2);
if (!entry) {
  console.error('Usage: node scripts/run-electron-test.mjs <node-entry> [args...]');
  process.exit(1);
}

const isolatedDisplay = process.platform === 'linux' && process.env.QUOTAWING_TEST_DESKTOP !== '1';
const environment = { ...process.env };
const artifactDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'quotawing-electron-test-'));
environment.QUOTAWING_TEST_ARTIFACT_DIR = artifactDirectory;
environment.PLAYWRIGHT_HTML_OUTPUT_DIR = path.join(artifactDirectory, 'html');
environment.PLAYWRIGHT_HTML_OPEN = 'never';
if (isolatedDisplay) {
  for (const key of [
    'DBUS_SESSION_BUS_ADDRESS',
    'DBUS_STARTER_ADDRESS',
    'DBUS_STARTER_BUS_TYPE',
    'GNOME_KEYRING_CONTROL',
    'AT_SPI_BUS_ADDRESS',
    'SESSION_MANAGER',
    'KDE_FULL_SESSION',
    'KDE_SESSION_VERSION',
    'XDG_SESSION_DESKTOP',
    'DESKTOP_SESSION',
    'WAYLAND_SOCKET',
    'WAYLAND_DISPLAY',
    'DISPLAY',
    'XAUTHORITY',
  ])
    delete environment[key];
  environment.XDG_CURRENT_DESKTOP = 'Xvfb';
  environment.NO_AT_BRIDGE = '1';
  environment.LIBGL_ALWAYS_SOFTWARE = '1';
  environment.HOME = path.join(artifactDirectory, 'home');
  environment.CODEX_HOME = path.join(environment.HOME, '.codex');
  environment.XDG_CONFIG_HOME = path.join(environment.HOME, '.config');
  environment.XDG_CACHE_HOME = path.join(environment.HOME, '.cache');
  environment.XDG_DATA_HOME = path.join(environment.HOME, '.local', 'share');
  environment.XDG_RUNTIME_DIR = path.join(artifactDirectory, 'runtime');
  fs.mkdirSync(environment.CODEX_HOME, { recursive: true, mode: 0o700 });
  fs.mkdirSync(environment.XDG_RUNTIME_DIR, { mode: 0o700 });
  environment.XDG_SESSION_TYPE = 'x11';
  console.log('[electron-test] Using an isolated Xvfb display; desktop focus stays untouched.');
}

const command = isolatedDisplay ? 'xvfb-run' : process.execPath;
const commandArgs = isolatedDisplay
  ? [
      '--auto-servernum',
      '--server-args=-screen 0 1920x1080x24 -nolisten tcp',
      'dbus-run-session',
      '--config-file=' + fileURLToPath(new URL('./lib/test-session.conf', import.meta.url)),
      '--',
      process.execPath,
      entry,
      ...args,
    ]
  : [entry, ...args];
const result = spawnSync(command, commandArgs, { env: environment, stdio: 'inherit' });
if (result.error) {
  console.error(
    isolatedDisplay
      ? 'Isolated Electron tests require xvfb-run, Xvfb and dbus-run-session on PATH. No desktop fallback was started.'
      : result.error.message,
  );
}
if (result.signal) console.error(`Electron test runner terminated: ${result.signal}`);
if (result.status === 0 && !result.error && !result.signal) {
  fs.rmSync(artifactDirectory, { recursive: true, force: true });
} else {
  console.error(`[electron-test] Diagnostic artifacts retained: ${artifactDirectory}`);
}
process.exit(result.status ?? 1);
