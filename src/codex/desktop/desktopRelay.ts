// This entry runs under the Node runtime bundled with ChatGPT. The desktop
// owns stdin and the server lifetime, including when QuotaWing is offline.
import { terminal, terminalHost, terminalEndpoint } from './terminal';
import { spawn } from 'node:child_process';
import { protectListener } from './windows';
import { randomUUID, randomBytes, createHash } from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import WebSocket from 'ws';
import { desktopParent, privateDirectory, serverEndpoint } from './linux';

async function run() {
  const [cli, desktop, ...args] = process.argv.slice(2);
  const dir = __dirname;
  const windows = process.platform === 'win32';
  if (!windows && args[0] === '--terminal-host') return terminalHost(dir, cli, desktop);
  if (!windows && args[0] === '--terminal') return terminal(dir, cli, desktop, args.slice(1));
  if (!windows) {
    privateDirectory(dir);
    if (!desktopParent(process.pid, desktop)) throw Error();
  }
  if (!args.includes('app-server')) throw Error();
  const link = path.join(dir, 'control-' + randomUUID());
  // Codex creates a private link to its actual control socket.
  if (fs.lstatSync(link, { throwIfNoEntry: false })) throw Error();
  const token = windows ? randomBytes(32).toString('hex') : undefined;
  const peer = windows
    ? null
    : terminalEndpoint(dir, { cli, desktop, node: process.execPath, launcher: '', version: '' });
  const server = peer
    ? null
    : token
      ? spawn(
          cli,
          [
            ...args,
            '--listen',
            'ws://127.0.0.1:0',
            '--ws-auth',
            'capability-token',
            '--ws-token-sha256',
            createHash('sha256').update(token).digest('hex'),
          ],
          { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true },
        )
      : spawn(
          '/usr/bin/setpriv',
          ['--pdeathsig', 'TERM', '--', cli, ...args, '--listen', 'unix://' + link],
          { stdio: ['ignore', 'ignore', 'inherit'] },
        );
  let socket: WebSocket | undefined;
  let stopping = false;
  const finish = (code: number) => {
    if (stopping) return;
    stopping = true;
    socket?.terminate();
    if (server && server.exitCode === null && !server.signalCode) {
      server.kill('SIGTERM');
      setTimeout(() => server.kill('SIGKILL'), 3500).unref();
    }
    process.exitCode = code;
    process.stdin.destroy();
  };
  server?.once('error', () => finish(1));
  server?.once('exit', (code) => {
    finish(code ?? 1);
    process.exit(process.exitCode);
  });
  process.once('SIGTERM', () => finish(0));
  process.once('SIGINT', () => finish(0));
  process.stdin.on('end', () => finish(0));
  process.stdout.on('error', () => finish(1));
  const pid = peer?.pid ?? server?.pid;
  if (!pid) return finish(1);
  try {
    const published = path.join(dir, 'server-' + pid);
    const identity = path.join(dir, 'identity-' + pid);
    const freeze = path.join(dir, 'freeze-' + pid);
    const manual = path.join(dir, 'manual-' + pid);
    const reads = new Set<string | number>();
    fs.rmSync(identity, { force: true });
    if (!peer) {
      fs.rmSync(freeze, { force: true });
      fs.rmSync(manual, { force: true });
    }
    let url: string;
    if (peer) {
      const marker = path.join(dir, 'peer-' + pid);
      fs.writeFileSync(marker, String(process.pid), { mode: 0o600 });
      process.on('exit', () => {
        try {
          if (fs.readFileSync(marker, 'utf8') === String(process.pid)) fs.unlinkSync(marker);
        } catch {}
      });
      url = 'ws+unix://' + peer.address + ':/';
    } else if (token && server?.stderr) {
      const port = await new Promise<number>((resolve, reject) => {
        const timeout = setTimeout(() => reject(Error()), 10000);
        const output = createInterface({ input: server.stderr! });
        output.on('line', (line) => {
          const match = line.match(/^\s*listening on: ws:\/\/127\.0\.0\.1:(\d+)\s*$/);
          if (match) {
            clearTimeout(timeout);
            resolve(Number(match[1]));
          }
        });
      });
      if (port < 1 || port > 65535) throw Error();
      url = 'ws://127.0.0.1:' + port;
      const secret = await protectListener(pid, port, token);
      fs.writeFileSync(published, secret, { flag: 'wx' });
    } else {
      for (let i = 0; !fs.existsSync(link); i++) {
        if (stopping || i > 200) throw Error();
        await delay(50);
      }
      fs.symlinkSync(link, published);
      const address = serverEndpoint(dir, pid, cli);
      if (!address) {
        fs.unlinkSync(published);
        throw Error();
      }
      url = 'ws+unix://' + address + ':/';
    }
    if (!peer)
      process.on('exit', () => {
        try {
          fs.unlinkSync(published);
          if (!windows) fs.rmSync(link, { force: true });
          fs.rmSync(identity, { force: true });
          fs.rmSync(freeze, { force: true });
        } catch {}
      });
    const ws = (socket = new WebSocket(url, {
      handshakeTimeout: 5000,
      perMessageDeflate: false,
      headers: token ? { Authorization: 'Bearer ' + token } : undefined,
    }));
    ws.on('error', () => finish(1));
    ws.on('close', () => finish(0));
    ws.on('message', (data) => {
      // The desktop must independently see the expected account on its own channel.
      try {
        const reply = JSON.parse(data.toString());
        if (reply.method === 'account/updated') fs.rmSync(identity, { force: true });
        if (!reply.method && reads.delete(reply.id)) {
          const user = reply.result?.userId;
          const workspace = reply.result?.workspaceRouting?.chatgptAccountId;
          if (typeof user === 'string' && typeof workspace === 'string')
            fs.writeFileSync(
              identity,
              createHash('sha256')
                .update(JSON.stringify([user, workspace]))
                .digest('hex'),
              { mode: 0o600 },
            );
          else fs.rmSync(identity, { force: true });
        }
      } catch {
        fs.rmSync(identity, { force: true });
      }
      if (!process.stdout.write(data.toString() + '\n')) {
        ws.pause();
        process.stdout.once('drain', () => ws.resume());
      }
    });
    await once(ws, 'open');
    if (!windows && 'ws+unix://' + serverEndpoint(dir, pid, cli) + ':/' !== url) throw Error();
    const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
    for await (const line of lines) {
      if (stopping) break;
      const request = JSON.parse(line);
      if (request.method === 'account/read' && request.id != null) reads.add(request.id);
      if (
        request.method === 'turn/interrupt' ||
        request.method === 'thread/goal/set' ||
        request.method === 'thread/goal/clear'
      )
        fs.writeFileSync(manual, randomUUID(), { mode: 0o600 });
      if (
        [
          'turn/start',
          'turn/steer',
          'thread/start',
          'thread/goal/set',
          'review/start',
          'command/exec',
          'thread/resume',
          'account/login/start',
        ].includes(request.method) &&
        fs.existsSync(freeze)
      ) {
        const until = Number(fs.readFileSync(freeze, 'utf8'));
        if (until > Date.now() && until <= Date.now() + 60000) {
          if (request.id != null)
            process.stdout.write(
              JSON.stringify({
                id: request.id,
                error: { code: -32000, message: 'Desktop restart in progress' },
              }) + '\n',
            );
          continue;
        }
      }
      await new Promise<void>((resolve, reject) =>
        ws.send(line, (error) => (error ? reject(error) : resolve())),
      );
    }
    finish(0);
  } catch {
    finish(1);
  }
}
void run().catch(() => process.exit(1));
