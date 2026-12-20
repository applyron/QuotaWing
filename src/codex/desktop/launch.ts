import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { writePrivateFileAtomically } from '../../utils/privateAtomicFile';
import { desktopPeer, terminalEndpoint } from './terminal';
import { desktopParent, processInfo, serverEndpoint, type Installation } from './linux';

export function findEndpoint(dir: string, install: Installation, desktops: number[]) {
  const connections = [];
  for (const file of fs.readdirSync(dir)) {
    if (!/^server-\d+$/.test(file)) continue;
    const pid = Number(file.slice(7));
    const owner = desktopParent(pid, install.desktop);
    const server = processInfo(pid);
    if (
      !server ||
      !owner ||
      !desktops.includes(owner) ||
      processInfo(server.parent)?.exe !== install.node
    )
      continue;
    const address = serverEndpoint(dir, pid, install.cli);
    if (address) connections.push({ address, pid, instance: [owner, pid, server.start].join('/') });
  }
  if (!connections.length) {
    const terminal = terminalEndpoint(dir, install);
    if (terminal && (!desktops.length || desktopPeer(dir, terminal.pid, install))) return terminal;
  }
  return connections.length === 1 ? connections[0] : null;
}

// argv is passed through verbatim. Only the interactive app-server transport
// changes. Startup policy, sign-in, CLI and exec-server run the selected binary.
export function launcherScript(install: Installation, relay: string) {
  const quote = (s: string) => "'" + s.replaceAll("'", "'\\''") + "'";
  return `#!/bin/sh
interactive() {
  server=no
  while [ "$#" -gt 0 ]; do
    case "$1" in
      -c|--config|--enable|--disable|--log-dir) [ "$#" -ge 2 ] || return 1; shift ;;
      --config=*|--enable=*|--disable=*|--log-dir=*|--analytics-default-enabled|--strict-config) ;;
      --plugin-mcp-launch-cwd|--mcp-launch-cwd) [ "$#" -ge 4 ] || return 1; shift 3 ;;
      app-server) [ "$server" = no ] || return 1; server=yes ;;
      *) return 1 ;;
    esac
    shift
  done
  [ "$server" = yes ]
}
if interactive "$@"; then
  exec ${[install.node, relay, install.cli, install.desktop].map(quote).join(' ')} "$@"
fi
exec ${quote(install.cli)} "$@"
`;
}

export function prepareRelay(dir: string, install: Installation) {
  const relay = path.join(dir, 'desktopRelay.cjs');
  const windows = process.platform === 'win32';
  const wrapper = path.join(dir, windows ? 'codex.exe' : 'codex');
  writePrivateFileAtomically(
    relay,
    fs.readFileSync(path.join(__dirname, 'desktopRelay.cjs'), 'utf8'),
  );
  const env: NodeJS.ProcessEnv = { ...process.env, CODEX_CLI_PATH: wrapper };
  if (windows) {
    const binary = path.join(process.resourcesPath, 'desktop-launcher.exe');
    if (!fs.existsSync(wrapper) || !fs.readFileSync(binary).equals(fs.readFileSync(wrapper)))
      fs.copyFileSync(binary, wrapper);
    env.QUOTAWING_SYSTEM_CLI = install.cli;
    env.QUOTAWING_DESKTOP_NODE = install.node;
    env.QUOTAWING_DESKTOP_RELAY = relay;
  } else {
    writePrivateFileAtomically(wrapper, launcherScript(install, relay));
    fs.chmodSync(wrapper, 0o700);
  }
  return env;
}

export async function launchDesktop(dir: string, install: Installation) {
  const env = prepareRelay(dir, install);
  for (const name of Object.keys(env)) {
    if (
      (name.startsWith('CODEX_') && !['CODEX_HOME', 'CODEX_CLI_PATH'].includes(name)) ||
      name.startsWith('ELECTRON_') ||
      name === 'NODE_OPTIONS' ||
      name === 'NODE_PATH'
    )
      delete (env as NodeJS.ProcessEnv)[name];
  }
  const child = spawn(install.launcher, [], {
    cwd: process.env.HOME ?? process.env.USERPROFILE,
    env,
    detached: true,
    stdio: 'ignore',
  });
  await new Promise<void>((resolve, reject) => {
    child.once('spawn', resolve);
    child.once('error', reject);
  });
  child.unref();
  return child.pid;
}
