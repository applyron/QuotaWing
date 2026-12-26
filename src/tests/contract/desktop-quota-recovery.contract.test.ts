import { expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { resolveCodexExecutable } from './codexExecutable';
import { serverEndpoint } from '../../codex/desktop/linux';
import { DesktopConnection } from '../../codex/desktop/session';
import { DesktopTask } from '../../codex/desktop/tasks';
import {
  captureTask,
  checkpointSchema,
  confirmInterruption,
  recoverTask,
} from '../../codex/desktop/recovery';

it
  .runIf(process.platform === 'linux' && process.env.QUOTAWING_SKIP_CODEX_CONTRACT !== '1')
  .each(['quota', 'approval'])(
  'handles %s on an isolated Codex app-server without replaying decisions',
  async (mode) => {
    const root = process.env.QUOTAWING_TEST_HOME!;
    const home = path.join(root, '.codex');
    const cli = resolveCodexExecutable();
    let requests = 0;
    const provider = createServer((req, res) => {
      req.resume();
      if (!req.url?.endsWith('/responses')) {
        res.writeHead(404).end();
        return;
      }
      // Hold the second request open so the real server can report the resumed turn.
      if (++requests !== 1) return;
      if (mode === 'approval') {
        const item = {
          type: 'function_call',
          call_id: 'test-call',
          name: 'exec_command',
          arguments: JSON.stringify({ cmd: 'echo test > approval-marker' }),
        };
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        for (const event of [
          { type: 'response.created', response: { id: 'r1' } },
          { type: 'response.output_item.done', item },
          { type: 'response.completed', response: { id: 'r1', output: [item] } },
        ])
          res.write('event: ' + event.type + '\ndata: ' + JSON.stringify(event) + '\n\n');
        res.end();
        return;
      }
      res.writeHead(429, { 'content-type': 'application/json' }).end(
        JSON.stringify({
          error: {
            type: 'usage_limit_reached',
            message: 'Usage limit reached',
            plan_type: 'team',
            resets_at: Math.floor(Date.now() / 1000) + 120,
            resets_in_seconds: 120,
          },
        }),
      );
    });
    provider.listen(0, '127.0.0.1');
    await once(provider, 'listening');
    const address = provider.address();
    if (!address || typeof address === 'string') throw Error('No local provider');
    fs.writeFileSync(
      path.join(home, 'config.toml'),
      `model_provider="local_test"
model="test"
[model_providers.local_test]
name="test"
base_url="http://127.0.0.1:${address.port}/v1"
wire_api="responses"
stream_max_retries=0
request_max_retries=0
`,
    );
    let task: DesktopTask | undefined;
    let starts = 0;
    async function run<T>(name: string, action: (rpc: DesktopConnection) => Promise<T>) {
      const link = path.join(root, name);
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
      const endpoint = () => serverEndpoint(root, child.pid!, cli);
      let rpc: DesktopConnection | undefined;
      try {
        fs.symlinkSync(link, path.join(root, 'server-' + child.pid));
        await expect.poll(endpoint, { timeout: 5000 }).toBeTruthy();
        const socket = endpoint()!;
        rpc = new DesktopConnection(
          socket,
          (event) => {
            if (event.method === 'turn/started') starts++;
            task?.apply(event);
          },
          () => {},
        );
        await rpc.open(async () => endpoint() === socket);
        return await action(rpc);
      } finally {
        rpc?.close();
        child.kill('SIGTERM');
        const timer = setTimeout(() => child.kill('SIGKILL'), 3000);
        try {
          await exited;
        } finally {
          clearTimeout(timer);
        }
      }
    }
    try {
      if (mode === 'approval') {
        await run('approval', async (rpc) => {
          const { thread } = (await rpc.request('thread/start', {
            cwd: root,
            approvalPolicy: 'untrusted',
            sandbox: 'read-only',
          })) as { thread: { id: string; cwd: string; status: { type: 'idle' } } };
          const threadId = thread.id;
          task = new DesktopTask(
            { instance: 'before', account: 'local', workspace: 'test' },
            thread,
          );
          await rpc.request('turn/start', { threadId, input: [{ type: 'text', text: 'test' }] });
          await expect.poll(() => task?.decision, { timeout: 5000 }).toBe('approval');
          const mark = await captureTask(rpc, task);
          expect(mark).toMatchObject({ waiting: true, decision: 'approval', safe: true });
          await rpc.request('turn/interrupt', { threadId, turnId: mark.turn });
          await expect.poll(() => confirmInterruption(rpc, mark)).toBe(true);
          expect(
            await recoverTask(
              rpc,
              mark,
              () => true,
              () => {},
            ),
          ).toBe('review');
          expect(starts).toBe(1);
          expect(fs.existsSync(path.join(root, 'approval-marker'))).toBe(false);
        });
        return;
      }
      const record = await run('before', async (rpc) => {
        const { thread } = (await rpc.request('thread/start', { cwd: root })) as {
          thread: { id: string; cwd: string; status: { type: 'idle' } };
        };
        const threadId = thread.id;
        task = new DesktopTask({ instance: 'before', account: 'local', workspace: 'test' }, thread);
        await rpc.request('thread/goal/set', {
          threadId,
          origin: 'user',
          status: 'active',
          objective: 'local test',
        });
        await rpc.request('turn/start', { threadId, input: [{ type: 'text', text: 'test' }] });
        await expect.poll(() => task?.quotaFailure).toBe(true);
        const mark = await captureTask(rpc, task);
        expect(mark).toMatchObject({ quotaFailure: true, goalStatus: 'usageLimited', safe: true });
        return checkpointSchema.parse(JSON.parse(JSON.stringify(mark)));
      });
      task = undefined;
      await run('after', async (rpc) => {
        const result = await recoverTask(
          rpc,
          record,
          () => true,
          () => {},
          async (ms) => {
            await new Promise((resolve) => setTimeout(resolve, ms === 3000 ? 500 : 10));
          },
        );
        expect(['natural', 'sent']).toContain(result);
        await expect.poll(() => requests).toBe(2);
        expect(starts).toBe(2);
        expect(await rpc.request('thread/goal/get', { threadId: record.thread })).toMatchObject({
          goal: { status: 'active' },
        });
      });
    } finally {
      provider.close();
      provider.closeAllConnections();
    }
  },
);
