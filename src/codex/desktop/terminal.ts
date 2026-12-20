import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import {
  desktopParent,
  privateDirectory,
  processInfo,
  runningDesktops,
  serverEndpoint,
  type Installation,
} from './linux';

function argsOf(pid: number) {
  try {
    return fs.readFileSync('/proc/' + pid + '/cmdline', 'utf8').split('\0');
  } catch {
    return [];
  }
}

export function isTerminalHost(dir: string, pid: number, install: Installation) {
  const info = processInfo(pid);
  if (!info || info.exe !== install.cli || processInfo(info.parent)?.exe !== install.node)
    return false;
  const args = argsOf(info.parent);
  return (
    args[1] === path.join(dir, 'desktopRelay.cjs') &&
    args[2] === install.cli &&
    args[3] === install.desktop &&
    args[4] === '--terminal-host'
  );
}

export function sharedClient(pid: number, server: number, install: Installation, dir: string) {
  if (processInfo(pid)?.exe !== install.cli) return false;
  const address = serverEndpoint(dir, server, install.cli);
  if (!address) return false;
  const args = argsOf(pid);
  return args.some((arg, i) => arg === '--remote' && args[i + 1] === 'unix://' + address);
}

export function terminalEndpoint(dir: string, install: Installation) {
  const live = [];
  for (const name of fs.readdirSync(dir)) {
    if (!/^server-\d+$/.test(name)) continue;
    const pid = Number(name.slice(7));
    const info = processInfo(pid);
    if (!info || !isTerminalHost(dir, pid, install)) continue;
    const address = serverEndpoint(dir, pid, install.cli);
    if (address) live.push({ pid, address, instance: [pid, pid, info.start].join('/') });
  }
  return live.length === 1 ? live[0] : null;
}

// A terminal session may predate the GUI. Bind its later GUI peer to the
// actual relay parent chain, never to a PID read from a file alone.
export function desktopPeer(dir: string, pid: number, install: Installation) {
  try {
    const relay = Number(fs.readFileSync(path.join(dir, 'peer-' + pid), 'utf8'));
    const parent = desktopParent(relay, install.desktop);
    const args = argsOf(relay);
    if (
      !parent ||
      !runningDesktops(install.desktop).includes(parent) ||
      processInfo(relay)?.exe !== install.node ||
      args[1] !== path.join(dir, 'desktopRelay.cjs') ||
      args[2] !== install.cli ||
      args[3] !== install.desktop ||
      !args.includes('app-server')
    )
      return null;
    return { parent, relay };
  } catch {
    return null;
  }
}

export async function terminalHost(dir: string, cli: string, desktop: string) {
  privateDirectory(dir);
  const install = { cli, desktop, node: process.execPath, launcher: '', version: '' };
  const link = path.join(dir, 'control-' + randomUUID());
  const child = spawn(
    '/usr/bin/setpriv',
    ['--pdeathsig', 'TERM', '--', cli, 'app-server', '--listen', 'unix://' + link],
    { stdio: 'ignore' },
  );
  await once(child, 'spawn');
  const pid = child.pid!;
  const published = path.join(dir, 'server-' + pid);
  try {
    for (let n = 0; n < 160 && !fs.existsSync(link) && child.exitCode === null; n++)
      await delay(50);
    if (!fs.existsSync(link)) return;
    for (const type of ['server', 'peer', 'freeze', 'manual', 'identity'])
      fs.rmSync(path.join(dir, type + '-' + pid), { force: true });
    fs.symlinkSync(link, published);
    // The first CLI must have time to attach. The host outlives that CLI
    // only while another real terminal or desktop is attached.
    let deadline = Date.now() + 7000;
    while (child.exitCode === null && !child.signalCode) {
      const connected =
        desktopPeer(dir, pid, install) ||
        fs
          .readdirSync('/proc')
          .some((name) => /^\d+$/.test(name) && sharedClient(Number(name), pid, install, dir));
      if (connected) deadline = Date.now() + 2500;
      if (Date.now() >= deadline) break;
      await delay(1200);
    }
  } finally {
    fs.rmSync(published, { force: true });
    if (child.exitCode === null && !child.signalCode) child.kill();
    fs.rmSync(link, { force: true });
  }
}

function desktopSocket(dir: string, install: Installation) {
  const owners = runningDesktops(install.desktop);
  for (const name of fs.readdirSync(dir)) {
    if (!/^server-\d+$/.test(name)) continue;
    const pid = Number(name.slice(7));
    const parent = desktopParent(pid, install.desktop);
    if (
      !parent ||
      !owners.includes(parent) ||
      processInfo(processInfo(pid)?.parent ?? 0)?.exe !== install.node
    )
      continue;
    const address = serverEndpoint(dir, pid, install.cli);
    if (address) return { pid, address };
  }
  return null;
}

async function runCli(cli: string, args: string[]) {
  const client = spawn(cli, args, { stdio: 'inherit' });
  const [code, signal] = await once(client, 'exit');
  process.exitCode = code ?? (signal === 'SIGINT' ? 130 : 1);
}

export async function terminal(dir: string, cli: string, desktop: string, args: string[]) {
  privateDirectory(dir);
  const install = { cli, desktop, node: process.execPath, launcher: '', version: '' };
  if (
    args.some(
      (a) =>
        /^--(?:remote|cloud|oss|help|version|profile|config|enable|disable|sandbox|local-provider|dangerously-)(?:$|=|-)/.test(
          a,
        ) || ['-h', '-V', '-p', '-c', '-s'].includes(a),
    )
  )
    return runCli(cli, args);
  const existing = () => desktopSocket(dir, install) ?? terminalEndpoint(dir, install);
  let endpoint = existing();
  const lock = path.join(dir, 'starting');
  let locked = false;
  try {
    if (!endpoint) {
      for (let n = 0; n < 100 && !endpoint; n++) {
        try {
          fs.writeFileSync(lock, String(process.pid), { flag: 'wx', mode: 0o600 });
          locked = true;
          endpoint = existing();
          break;
        } catch {
          if (fs.existsSync(lock)) {
            const holder = Number(fs.readFileSync(lock, 'utf8'));
            if (holder > 1 && !processInfo(holder)) fs.rmSync(lock, { force: true });
          }
          await delay(50);
          endpoint = existing();
        }
      }
      if (!endpoint && locked) {
        const host = spawn(
          process.execPath,
          [path.join(dir, 'desktopRelay.cjs'), cli, desktop, '--terminal-host'],
          { stdio: 'ignore', detached: true },
        );
        await once(host, 'spawn');
        host.unref();
        for (let n = 0; n < 160 && !endpoint && host.exitCode === null; n++) {
          await delay(50);
          endpoint = existing();
        }
      }
      if (locked) {
        fs.rmSync(lock, { force: true });
        locked = false;
      }
    }
    if (!endpoint) return await runCli(cli, args);
    if (fs.existsSync(path.join(dir, 'freeze-' + endpoint.pid))) throw Error('Switch in progress');
    const remote = ['--remote', 'unix://' + endpoint.address];
    const cmd =
      args[0] === 'exec' || args[0] === 'e'
        ? [args[0], ...remote, ...args.slice(1)]
        : [...remote, ...args];
    await runCli(cli, cmd);
  } finally {
    if (locked) fs.rmSync(lock, { force: true });
  }
}
