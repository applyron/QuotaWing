import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);
const launchers = ['/usr/bin/chatgpt', '/opt/chatgpt/chatgpt'];
export interface Installation {
  launcher: string;
  desktop: string;
  node: string;
  cli: string;
  version: string;
}

function executable(file: string, userOwned = false) {
  try {
    const real = fs.realpathSync.native(file);
    const stat = fs.statSync(real);
    if (
      !stat.isFile() ||
      (stat.uid !== 0 && (!userOwned || stat.uid !== process.getuid?.())) ||
      stat.mode & 0o022
    )
      return;
    fs.accessSync(real, fs.constants.X_OK);
    return real;
  } catch {
    return;
  }
}

export async function detectDesktop(systemCli: string): Promise<Installation | null> {
  if (process.platform !== 'linux' || !executable('/usr/bin/setpriv')) return null;
  for (const candidate of launchers) {
    const launcher = executable(candidate);
    if (!launcher) continue;
    const root = path.dirname(launcher);
    const desktop = executable(path.join(root, 'ChatGPT'));
    const node = executable(path.join(root, 'resources/node'));
    if (!desktop || !node) continue;
    const cli = executable(systemCli, true);
    if (!cli || cli.startsWith(path.join(root, 'resources') + path.sep)) return null;
    try {
      const opts = { timeout: 4000, maxBuffer: 65536 };
      const version = (await run(cli, ['--version'], opts)).stdout.match(
        /^codex-cli (\d+\.\d+\.\d+(?:-[\w.]+)?)\s*$/,
      )?.[1];
      if (!version) return null;
      const help = (await run(cli, ['app-server', '--help'], opts)).stdout;
      if (!help.includes('--listen') || !help.includes('unix://')) return null;
      return { launcher, desktop, node, cli, version };
    } catch {
      return null;
    }
  }
  return null;
}

export function privateDirectory(dir: string) {
  const stat = fs.lstatSync(dir);
  if (!stat.isDirectory() || stat.uid !== process.getuid?.() || stat.mode & 0o077)
    throw Error('Unsafe runtime directory');
}

export function runtimeDirectory(home: string) {
  const parent = process.env.XDG_RUNTIME_DIR || path.join('/run/user', String(process.getuid?.()));
  privateDirectory(parent);
  const key = createHash('sha256')
    .update(os.homedir())
    .update('\0')
    .update(home)
    .digest('hex')
    .slice(0, 16);
  const dir = path.join(parent, 'quotawing-' + key);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  privateDirectory(dir);
  return dir;
}

export function processInfo(pid: number) {
  if (!Number.isSafeInteger(pid) || pid <= 1) return null;
  try {
    const base = '/proc/' + pid;
    if (fs.statSync(base).uid !== process.getuid?.()) return null;
    const stat = fs.readFileSync(base + '/stat', 'utf8');
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    return { exe: fs.readlinkSync(base + '/exe'), parent: Number(fields[1]), start: fields[19] };
  } catch {
    return null;
  }
}

// A stale descriptor, a reused PID or a socket belonging to another service
// must never be sufficient to join a conversation.
export function serverEndpoint(dir: string, pid: number, cli: string) {
  privateDirectory(dir);
  const server = processInfo(pid);
  if (!server || server.exe !== cli) return null;
  const link = path.join(dir, 'server-' + pid);
  try {
    const socket = fs.realpathSync.native(link);
    const stat = fs.statSync(socket);
    if (!stat.isSocket() || stat.uid !== process.getuid?.() || stat.mode & 0o077) return null;
    privateDirectory(path.dirname(socket));
    const fds = '/proc/' + pid + '/fd';
    const owned = new Set(
      fs.readdirSync(fds).map((fd) => {
        try {
          return fs.readlinkSync(path.join(fds, fd));
        } catch {
          return null;
        }
      }),
    );
    // Codex can publish the listener as a hard link. Match the actual bound
    // inode even when its address differs from the requested control path.
    for (const line of fs.readFileSync('/proc/' + pid + '/net/unix', 'utf8').split('\n')) {
      const match = line.match(/^\S+\s+\S+\s+\S+\s+00010000\s+0001\s+01\s+(\d+)\s+(\/.+)$/);
      if (!match || !owned.has('socket:[' + match[1] + ']')) continue;
      const address = match[2];
      const bound = fs.lstatSync(address);
      if (bound.ino !== stat.ino || bound.dev !== stat.dev) continue;
      privateDirectory(path.dirname(address));
      if (processInfo(pid)?.start === server.start) return address;
    }
    return null;
  } catch {
    return null;
  }
}

export function desktopParent(pid: number, desktop: string) {
  let current = processInfo(pid);
  let result: number | undefined;
  for (let depth = 0; current && depth < 10; depth++) {
    const parent: number = current.parent;
    current = processInfo(parent);
    if (current?.exe === desktop) result = parent;
    else if (result) break;
  }
  return result;
}

export function runningDesktops(desktop: string) {
  // Electron clears its initial environment. The per-profile singleton
  // lock identifies the main process without conflating other X sessions.
  const profile = path.join(
    process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'),
    'Codex',
  );
  try {
    const target = fs.readlinkSync(path.join(profile, 'SingletonLock'));
    const pid = Number(target.slice(target.lastIndexOf('-') + 1));
    if (processInfo(pid)?.exe !== desktop) return [];
    if (fs.readFileSync('/proc/' + pid + '/cmdline', 'utf8').includes('\0--type=')) return [];
    return [pid];
  } catch {
    return [];
  }
}
