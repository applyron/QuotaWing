import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { getCodexHomePath } from '../codexAuth';
import { desktopPeer, isTerminalHost, sharedClient } from './terminal';
import { findEndpoint } from './launch';
import { type Installation, processInfo, runningDesktops, runtimeDirectory } from './linux';
import { closeWindowsOwner, windowsDirectory, windowsDesktops, windowsEndpoint } from './windows';
import type { Scope } from './tasks';
import { fingerprint } from './recovery';

// ChatGPT's browser tool starts a private stdio app-server under its bundled
// node_repl. Only count it as part of the desktop during rotation preflight.
// After shutdown the normal global inventory must still be empty.
function browserToolServer(client: number, server: number, start: string, install: Installation) {
  const child = processInfo(client);
  if (!child || child.exe !== install.cli) return false;
  const tool = processInfo(child.parent);
  const helper = path.join(
    path.dirname(install.desktop),
    'resources',
    'cua_node',
    'bin',
    'node_repl',
  );
  if (tool?.exe !== helper || tool.parent !== server) return false;
  const host = processInfo(server);
  if (host?.exe !== install.cli || host.start !== start) return false;
  try {
    return (
      fs.readFileSync('/proc/' + child.parent + '/cmdline', 'utf8') ===
        [helper, '--require-browser-access', ''].join('\0') &&
      fs.readFileSync('/proc/' + client + '/cmdline', 'utf8') ===
        [install.cli, 'app-server', '--listen', 'stdio://', ''].join('\0') &&
      processInfo(client)?.start === child.start &&
      processInfo(child.parent)?.start === tool.start
    );
  } catch {
    return false;
  }
}

export function managedInstance(scope: Scope, install: Installation) {
  const win = process.platform === 'win32';
  const dir = (win ? windowsDirectory : runtimeDirectory)(getCodexHomePath());
  const [owner, pid, serverStart, stamp] = scope.instance.split('/');
  const file = (kind: string) => path.join(dir, kind + '-' + pid);
  const read = (kind: string) => {
    try {
      return fs.readFileSync(file(kind), 'utf8');
    } catch {
      return '';
    }
  };
  const peer = !win && owner === pid ? desktopPeer(dir, Number(pid), install) : null;
  const identity = () =>
    !win && owner === pid
      ? isTerminalHost(dir, Number(pid), install) &&
        (!peer || read('identity') === fingerprint(scope.account, scope.workspace)) &&
        processInfo(Number(pid))?.start === serverStart
      : read('identity') === fingerprint(scope.account, scope.workspace);
  const desktop = Number(owner);
  const start = win ? stamp : processInfo(desktop)?.start;
  const exact = async () => {
    const found = win
      ? await windowsEndpoint(dir, install, await windowsDesktops(install.desktop))
      : findEndpoint(dir, install, runningDesktops(install.desktop));
    return (
      !!start &&
      found?.instance === scope.instance &&
      (win || processInfo(desktop)?.start === start)
    );
  };
  return {
    identity,
    peer,
    client: (client: number) =>
      !win &&
      (client === peer?.relay ||
        sharedClient(client, Number(pid), install, dir) ||
        (process.platform === 'linux' &&
          browserToolServer(client, Number(pid), serverStart, install))),
    exact,
    manual: () => read('manual'),
    markManual: () => fs.writeFileSync(file('manual'), randomUUID(), { mode: 0o600 }),
    freeze() {
      fs.writeFileSync(file('freeze'), String(Date.now() + 55000), { mode: 0o600, flag: 'wx' });
      return () => fs.rmSync(file('freeze'), { force: true });
    },
    async stop(safe: () => boolean) {
      if (peer) {
        const peerStart = processInfo(peer.parent)?.start;
        if (
          !peerStart ||
          !(await exact()) ||
          !safe() ||
          desktopPeer(dir, Number(pid), install)?.parent !== peer.parent
        )
          throw Error('Desktop changed');
        process.kill(peer.parent, 'SIGTERM');
        for (let n = 0; n < 40 && processInfo(peer.parent)?.start === peerStart; n++)
          await delay(200);
        if (processInfo(peer.parent)?.start === peerStart) throw Error('Desktop still running');
        if (!processInfo(Number(pid))) return;
      }
      for (const force of [false, true]) {
        if (!(await exact()) || !safe() || !start) throw Error('Ownership changed');
        if (win) await closeWindowsOwner(desktop, start, install.desktop, force);
        else process.kill(desktop, force ? 'SIGKILL' : 'SIGTERM');
        for (let i = 0; i < 40; i++) {
          await delay(200);
          if (win) {
            if (!(await windowsDesktops(install.desktop)).includes(desktop)) return;
            await delay(800);
          } else if (processInfo(desktop)?.start !== start) {
            // The owner is gone. Its helpers may still be draining. Callers
            // verify the process inventory before any account change.
            return;
          }
        }
      }
      throw Error('Desktop still running');
    },
  };
}
