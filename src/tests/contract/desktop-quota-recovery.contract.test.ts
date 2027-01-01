import { expect, it, vi } from 'vitest';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { resolveCodexExecutable } from './codexExecutable';
import { serverEndpoint } from '../../codex/desktop/linux';
import { DesktopConnection } from '../../codex/desktop/session';
import { startChat, snapshot, control, history, listChats } from '../../telegram/conversations';
import { listProjects } from '../../telegram/projects';
import { Sessions, type Follow } from '../../telegram/sessions';
import { tr } from '../../telegram/text';
import type { Message } from '../../telegram/format';
import { sharedDesktop } from '../../codex/desktop/service';
import { DesktopTask } from '../../codex/desktop/tasks';
import {
  captureTask,
  checkpointSchema,
  confirmInterruption,
  recoverTask,
} from '../../codex/desktop/recovery';

it
  .runIf(process.platform === 'linux' && process.env.QUOTAWING_SKIP_CODEX_CONTRACT !== '1')
  .each(['panel', 'quota', 'approval', 'telegram', 'steer'])(
  'handles %s on an isolated Codex app-server without replaying decisions',
  async (mode) => {
    const root = process.env.QUOTAWING_TEST_HOME!;
    const home = path.join(root, '.codex');
    const cli = resolveCodexExecutable();
    let requests = 0;
    const telegram = mode === 'telegram' || mode === 'steer';
    const firstResponse = Promise.withResolvers<void>();
    const provider = createServer(async (req, res) => {
      req.resume();
      if (!req.url?.endsWith('/responses')) {
        res.writeHead(404).end();
        return;
      }
      // Hold the second request open so the real server can report the resumed turn.
      if (mode === 'panel') {
        requests++;
        return;
      }
      if (++requests !== 1 && !telegram) return;
      if (mode === 'steer' && requests === 1) await firstResponse.promise;
      if (mode === 'approval' || telegram) {
        const item = telegram
          ? {
              type: 'message',
              id: 'msg' + requests,
              role: 'assistant',
              phase: 'final_answer',
              content: [{ type: 'output_text', text: 'Final ' + requests }],
            }
          : {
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
      if (mode === 'panel') {
        const saved = await run('panel', async (rpc) => {
          const valid = () => true,
            mark = vi.fn();
          await rpc.request('project/create', {
            name: 'No prior sessions',
            roots: [{ path: root }],
            idempotencyKey: crypto.randomUUID(),
          });
          const project = (await listProjects(rpc)).data.find(
            (p) => p.name === 'No prior sessions',
          )!;
          expect(project.roots).toContainEqual({ path: root });
          expect((await listChats(rpc, undefined, root, project.id)).data).toHaveLength(0);
          const { thread, turn } = await startChat(rpc, root, 'first request', valid, project);
          expect(thread.projectId).toBe(project.id);
          await expect.poll(() => requests).toBe(1);
          const first = await snapshot(rpc, thread);
          expect(first.last?.id).toBe(turn);
          expect((await history(rpc, thread)).text).toContain('first request');
          await control(rpc, first, 'pause', '', valid, mark);
          const paused = await snapshot(rpc, thread);
          expect(paused.last?.status).toBe('interrupted');
          const resumed = await control(rpc, paused, 'resume', 'continue', valid, mark);
          await expect.poll(() => requests).toBe(2);
          const again = await snapshot(rpc, thread);
          expect(again.last?.id).toBe(resumed);
          await expect(control(rpc, first, 'stop', '', valid, mark)).rejects.toThrow();
          await control(rpc, again, 'stop', '', valid, mark);
          const stopped = await snapshot(rpc, thread);
          await control(rpc, stopped, 'goal', 'Test goal', valid, mark);
          await expect.poll(async () => (await snapshot(rpc, thread)).goal?.status).toBe('active');
          await expect.poll(() => requests).toBe(3);
          const goal = await snapshot(rpc, thread);
          await control(rpc, goal, 'pause', '', valid, mark);
          const held = await snapshot(rpc, thread);
          expect(held.goal?.status).toBe('paused');
          await control(rpc, held, 'resume', '', valid, mark);
          await expect.poll(() => requests).toBe(4);
          expect(
            (await listChats(rpc, undefined, root, project.id)).data.map((t) => t.id),
          ).toContain(thread.id);
          await control(rpc, await snapshot(rpc, thread), 'pause', '', valid, mark);
          return thread;
        });
        await run('past', async (rpc) => {
          const previous = await snapshot(rpc, saved);
          expect(previous.thread.status.type).toBe('notLoaded');
          expect((await history(rpc, saved)).text).toBeDefined();
          await control(rpc, previous, 'resume', '', () => true, vi.fn());
          await expect.poll(() => requests).toBe(5);
        });
        return;
      }
      if (telegram) {
        await run('telegram', async (rpc) => {
          const { thread } = (await rpc.request('thread/start', { cwd: root })) as {
            thread: { id: string; cwd: string; status: { type: 'idle' } };
          };
          const scope = { instance: 'local', account: 'test', workspace: 'test' };
          task = new DesktopTask(scope, thread);
          await rpc.request('turn/start', {
            threadId: thread.id,
            input: [{ type: 'text', text: 'hello' }],
          });
          if (mode === 'steer') {
            await expect.poll(() => requests).toBe(1);
            expect(task.operation).toBe('inProgress');
          } else await expect.poll(() => task?.operation).toBe('completed');
          const link = {
            rpc,
            index: { scope, tasks: new Map([[thread.id, task]]) },
          } as unknown as NonNullable<ReturnType<typeof sharedDesktop.connection>>;
          const connection = vi.spyOn(sharedDesktop, 'connection').mockReturnValue(link);
          try {
            const replies: Message[] = [];
            const follows: Follow[] = [];
            const current = () => true;
            const sessions = new Sessions({
              bot: 30,
              owner: 20,
              current,
              enabled: current,
              words: () => tr,
              follows,
              save: () => {},
              send: async (m) => replies.push(m),
              verify: async () => ({ current, user: 'test' }),
              write: (_t, action) => action(rpc, current),
              requests: async () => {},
            });
            const chat = { type: 'private', id: 20 },
              from = { id: 20, is_bot: false },
              date = Math.floor(Date.now() / 1000);
            const target = (message_id: number) => ({
              message_id,
              chat,
              from: { id: 30, is_bot: true },
            });
            await sessions.handle({
              update_id: 1,
              message: { message_id: 4, chat, from, date, text: '/oturumlar' },
            });
            expect(replies[0].text).toContain(tr.sessions);
            await sessions.handle({
              update_id: 2,
              callback_query: {
                id: 'cb',
                from,
                message: target(1),
                data: replies[0].buttons![0].callback_data,
              },
            });
            await sessions.handle({
              update_id: 3,
              message: {
                message_id: 5,
                chat,
                from,
                date,
                text: 'second',
                reply_to_message: target(2),
              },
            });
            firstResponse.resolve();
            expect(replies[2].text).toContain(tr.queued);
            await expect.poll(() => starts).toBe(mode === 'steer' ? 1 : 2);
            await expect.poll(() => task?.operation).toBe('completed');
            await sessions.tick(link, current, 'test');
            expect(replies[3].text).toContain('Final 2');
            expect(follows).toHaveLength(0);
          } finally {
            firstResponse.resolve();
            connection.mockRestore();
          }
        });
        return;
      }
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
