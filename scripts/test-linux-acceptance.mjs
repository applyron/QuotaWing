import { spawnSync } from 'node:child_process';
import fs from 'node:fs';

// Limit process inventory and networking to the test. A private /tmp also
// prevents Xvfb from seeing lock files whose PIDs belong to another namespace.
if (process.platform !== 'linux') throw Error('Linux acceptance requires bubblewrap and Xvfb');
const mesa = '/usr/share/glvnd/egl_vendor.d/50_mesa.json';
const result = spawnSync(
  'bwrap',
  [
    '--unshare-pid',
    '--unshare-net',
    '--die-with-parent',
    '--ro-bind',
    '/',
    '/',
    '--tmpfs',
    '/tmp',
    '--dir',
    '/tmp/.X11-unix',
    '--ro-bind',
    process.cwd(),
    process.cwd(),
    '--proc',
    '/proc',
    '--dev',
    '/dev',
    ...(fs.existsSync(mesa) ? ['--setenv', '__EGL_VENDOR_LIBRARY_FILENAMES', mesa] : []),
    '--setenv',
    'QUOTAWING_PRIVATE_PID',
    '1',
    '--',
    process.execPath,
    'scripts/run-electron-test.mjs',
    'node_modules/@playwright/test/cli.js',
    'test',
    '--config',
    'config/playwright/acceptance.config.ts',
    ...process.argv.slice(2),
  ],
  { stdio: 'inherit' },
);
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
