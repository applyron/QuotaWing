import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import { once } from 'node:events';
import { execFileSync } from 'node:child_process';
import { launcherScript, findEndpoint } from '../../codex/desktop/launch';
import { privateDirectory, serverEndpoint, processInfo } from '../../codex/desktop/linux';

describe.skipIf(process.platform !== 'linux')('desktop endpoint', () => {
  it('rejects permissive directories, impostors, stale sockets and unrelated clients', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ca-'));
    const address = path.join(root, 'listener');
    const file = path.join(root, 'server-' + process.pid);
    const server = net.createServer();
    const cli = fs.realpathSync.native(process.execPath);
    try {
      server.listen(address);
      await once(server, 'listening');
      fs.linkSync(address, file);
      fs.chmodSync(address, 0o600);
      expect(serverEndpoint(root, process.pid, cli)).toBe(address);
      expect(serverEndpoint(root, process.pid, '/wrong')).toBeNull();
      expect(processInfo(1)).toBeNull();
      expect(
        findEndpoint(root, { node: cli, desktop: cli, launcher: cli, cli, version: 'x' }, []),
      ).toBeNull();
      fs.chmodSync(address, 0o666);
      expect(serverEndpoint(root, process.pid, cli)).toBeNull();
      fs.chmodSync(root, 0o755);
      expect(() => privateDirectory(root)).toThrow();
      fs.chmodSync(root, 0o700);
      fs.chmodSync(address, 0o600);
      server.close();
      await once(server, 'close');
      expect(serverEndpoint(root, process.pid, cli)).toBeNull();
    } finally {
      if (server.listening) server.close();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
  it('forwards policy, startup, login and explicitly configured transports unchanged', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ca-'"));
    try {
      const cli = path.join(root, 'cli');
      const node = path.join(root, 'node');
      const wrapper = path.join(root, 'codex');
      fs.writeFileSync(cli, '#!/bin/sh\nprintf "%s\\n" "$@"', { mode: 0o700 });
      fs.writeFileSync(node, '#!/bin/sh\nprintf relay', { mode: 0o700 });
      fs.writeFileSync(
        wrapper,
        launcherScript(
          { node, cli, desktop: 'desktop', launcher: 'launcher', version: 'x' },
          'bridge',
        ),
        { mode: 0o700 },
      );
      const run = (...args: string[]) => execFileSync(wrapper, args, { encoding: 'utf8' }).trim();
      for (const args of [
        ['login'],
        ['--version'],
        ['exec', 'app-server'],
        ['app-server', '--startup-oauth'],
        ['-c', 'features.code_mode_host=true', 'app-server', '--startup-oauth'],
        ['app-server', '--print-startup-config'],
        ['app-server', '--listen', 'stdio://'],
        ['app-server', 'proxy'],
      ])
        expect(run(...args)).toBe(args.join('\n'));
      expect(run('app-server', '--analytics-default-enabled')).toBe('relay');
      expect(
        run(
          '-c',
          'features.code_mode_host=true',
          'app-server',
          '--analytics-default-enabled',
          '-c',
          'features.statsig_gates=true',
        ),
      ).toBe('relay');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
