import { expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { resolveCodexExecutable } from './codexExecutable';
import { serverEndpoint } from '../../codex/desktop/linux';
import { DesktopConnection } from '../../codex/desktop/session';

it.runIf(process.platform === 'linux' && process.env.QUOTAWING_SKIP_CODEX_CONTRACT !== '1')(
  'reads the isolated Codex session before and after reconnecting',
  async () => {
    const root = process.env.QUOTAWING_TEST_HOME!;
    const home = path.join(root, '.codex');
    const cli = resolveCodexExecutable();
    const link = path.join(root, 'control');
    const child = spawn(
      '/usr/bin/setpriv',
      ['--pdeathsig', 'TERM', '--', cli, 'app-server', '--listen', 'unix://' + link],
      {
        cwd: root,
        stdio: 'ignore',
        env: {
          PATH: process.env.PATH,
          HOME: root,
          CODEX_HOME: home,
          XDG_RUNTIME_DIR: root,
          TMPDIR: root,
        },
      },
    );
    const exited = once(child, 'exit');
    const pid = child.pid!;
    const endpoint = () => serverEndpoint(root, pid, cli);
    const sessions: DesktopConnection[] = [];
    let disconnects = 0;
    const connect = async () => {
      const address = endpoint();
      if (!address) throw Error('Unverified app-server');
      const rpc = new DesktopConnection(
        address,
        () => {},
        () => {
          disconnects++;
        },
      );
      sessions.push(rpc);
      expect(await rpc.open(async () => endpoint() === address)).toBe(home);
      return rpc;
    };
    try {
      fs.symlinkSync(link, path.join(root, 'server-' + pid));
      await expect.poll(endpoint, { timeout: 15000 }).toBeTruthy();
      const client = await connect();
      const [threads, user] = await Promise.all([
        client.request('thread/loaded/list', { limit: 1 }),
        client.request('account/read', { refreshToken: false }),
      ]);
      expect(threads).toMatchObject({ data: [] });
      expect(user).toMatchObject({ account: null });
      expect(disconnects).toBe(0);
      client.close();
      expect(disconnects).toBe(1);
      const next = await connect();
      expect(await next.request('thread/loaded/list', { limit: 1 })).toMatchObject({ data: [] });
      expect(disconnects).toBe(1);
    } finally {
      for (const client of sessions) client.close();
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
      const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
      try {
        await exited;
      } finally {
        clearTimeout(timer);
      }
    }
  },
);
