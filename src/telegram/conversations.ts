import { randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { z } from 'zod';
import type { Rpc } from '../codex/desktop/session';
import { pendingQuestion, threadSchema } from '../codex/desktop/tasks';
import { fingerprint } from '../codex/desktop/recovery';
import { redactSecretsFromText } from '../utils/secretRedaction';
import { checkProject, type Project } from './projects';
import { direct, read, threadInfo } from './sessions';

export type Chat = { id: string; cwd: string; name?: string | null };
export type Snapshot = Awaited<ReturnType<typeof snapshot>>;
const goals = z.object({
  goal: z.object({ createdAt: z.number(), objective: z.string(), status: z.string() }).nullable(),
});
export async function listChats(rpc: Rpc, cursor?: string, cwd?: string, projectId?: string) {
  const page = z
    .object({ data: z.array(threadInfo.shape.thread), nextCursor: z.string().nullish() })
    .parse(
      await rpc.request('thread/list', {
        cursor,
        cwd,
        ...(projectId && { projectId }),
        limit: cwd ? 8 : 100,
        currentAccountOnly: true,
        archived: false,
        sortKey: 'updated_at',
        sortDirection: 'desc',
        modelProviders: [],
      }),
    );
  return {
    data: page.data.filter(
      (t) => direct(t) && (!cwd || cwd === t.cwd) && (!projectId || projectId === t.projectId),
    ),
    cursor: page.nextCursor || undefined,
  };
}
export async function snapshot(rpc: Rpc, c: Chat) {
  const t = await read(rpc, c.id);
  if (!direct(t) || t.cwd !== c.cwd) throw Error('Conversation changed');
  const threadId = c.id;
  const last = z.object({ data: threadSchema.shape.turns.unwrap().max(1) }).parse(
    await rpc.request('thread/turns/list', {
      threadId,
      sortDirection: 'desc',
      limit: 1,
      itemsView: 'full',
      deferImages: true,
    }),
  ).data[0];
  const { goal } = goals.parse(await rpc.request('thread/goal/get', { threadId }));
  return {
    thread: t,
    goal,
    last,
    waiting: !!t.status.activeFlags?.length || pendingQuestion(last?.items ?? []),
    key: fingerprint(c.id, c.cwd, last?.id, last?.status, goal, t.status.type),
  };
}
const event = z.object({
  type: z.string(),
  text: z.string().nullish(),
  command: z.string().nullish(),
  aggregatedOutput: z.string().nullish(),
  status: z.string().nullish(),
  tool: z.string().nullish(),
  changes: z.array(z.object({ path: z.string() })).nullish(),
  content: z.unknown().optional(),
});
export async function history(rpc: Rpc, chat: Chat, cursor?: string, locale = 'en') {
  const thread = await read(rpc, chat.id);
  if (thread.cwd !== chat.cwd || !direct(thread)) throw Error('Conversation changed');
  const page = z
    .object({
      data: z.array(z.object({ items: z.array(z.unknown()) })),
      nextCursor: z.string().nullish(),
    })
    .parse(
      await rpc.request('thread/turns/list', {
        threadId: chat.id,
        cursor,
        limit: 1,
        sortDirection: 'desc',
        itemsView: 'full',
        deferImages: true,
      }),
    );
  const lines: string[] = [];
  for (const raw of page.data[0]?.items ?? []) {
    const i = event.safeParse(raw).data;
    if (!i) continue;
    const labels: Record<string, string> = {
      completed: 'tamamlandı',
      failed: 'hata',
      declined: 'reddedildi',
      inProgress: 'çalışıyor',
      interrupted: 'kesildi',
    };
    const status = i.status ? (locale === 'tr' ? (labels[i.status] ?? i.status) : i.status) : '';
    let line = '';
    if (i.type === 'userMessage') {
      const input = z.array(z.object({ text: z.string().optional() })).safeParse(i.content).data;
      line = '👤 ' + (input ?? []).map((v) => v.text ?? '📎').join(' ');
    } else if (i.type === 'agentMessage' && i.text) line = '🤖 ' + i.text;
    else if (i.type === 'plan') line = '📋 ' + i.text;
    else if (i.type === 'commandExecution')
      line =
        '⌨ ' + (i.command ?? '') + ' · ' + status + '\n' + (i.aggregatedOutput ?? '').slice(-2000);
    else if (i.type === 'fileChange')
      line = '📝 ' + (i.changes?.map((c) => c.path).join(', ') ?? '') + ' · ' + status;
    else if (i.type === 'mcpToolCall') line = '🔧 ' + (i.tool ?? '') + ' · ' + status;
    if (line) lines.push(redactSecretsFromText(line));
  }
  return { text: lines.join('\n\n'), cursor: page.nextCursor || undefined };
}
export type Operation = 'stop' | 'pause' | 'resume' | 'goal' | 'message';
const started = z.object({ turn: z.object({ id: z.string().min(1) }) });
export async function startTurn(rpc: Rpc, threadId: string, text: string) {
  return started.parse(
    await rpc.request('turn/start', {
      threadId,
      clientUserMessageId: randomUUID(),
      input: [{ type: 'text', text }],
    }),
  ).turn.id;
}
export async function startChat(
  rpc: Rpc,
  cwd: string,
  text: string,
  valid: () => boolean,
  project?: Project,
) {
  if (project) await checkProject(rpc, project, cwd);
  if (!valid()) throw Error('Disconnected');
  const { thread } = threadInfo.parse(
    await rpc.request('thread/start', { cwd, ...(project && { projectId: project.id }) }),
  );
  if (
    !valid() ||
    (project && thread.projectId !== project.id) ||
    !direct(thread) ||
    thread.cwd !== cwd ||
    thread.status.type !== 'idle' ||
    thread.turns?.length
  )
    throw Error('New thread unavailable');
  return { thread, turn: await startTurn(rpc, thread.id, text) };
}
async function nextGoalTurn(rpc: Rpc, chat: Chat, prior: string | undefined, valid: () => boolean) {
  for (let n = 0; n < 6 && valid(); n++) {
    const after = await snapshot(rpc, chat);
    if (after.last && after.last.id !== prior) return after.last.id;
    await wait(100);
  }
}
export async function control(
  rpc: Rpc,
  before: Snapshot,
  op: Operation,
  text: string,
  valid: () => boolean,
  mark: () => void,
) {
  const c = before.thread,
    threadId = c.id;
  let current = await snapshot(rpc, c);
  if (!valid() || current.key !== before.key || current.waiting) throw Error('State changed');
  if (current.thread.status.type === 'notLoaded') {
    if (current.last?.status === 'inProgress') throw Error('Busy');
    const { thread } = threadInfo.parse(
      await rpc.request('thread/resume', { threadId, excludeTurns: true }),
    );
    if (thread.id !== threadId || thread.cwd !== c.cwd || !direct(thread) || !valid())
      throw Error('Moved');
    current = await snapshot(rpc, c);
    if (
      current.last?.id !== before.last?.id ||
      current.last?.status !== before.last?.status ||
      fingerprint(current.goal) !== fingerprint(before.goal) ||
      !valid() ||
      current.waiting
    )
      throw Error('State changed');
  }
  const { thread, last, goal } = current;
  const running = thread.status.type === 'active' && last?.status === 'inProgress';
  const idle = thread.status.type === 'idle' && last?.status !== 'inProgress';
  const setGoal = async (status: 'active' | 'paused', objective?: string) => {
    const result = goals.parse(
      await rpc.request('thread/goal/set', { threadId, status, objective, origin: 'user' }),
    );
    if (result.goal?.status !== status || result.goal.objective !== (objective ?? goal?.objective))
      throw Error('Goal changed');
  };
  if (op === 'message') {
    if (running) {
      const r = await rpc.request('turn/steer', {
        threadId,
        expectedTurnId: last.id,
        input: [{ type: 'text', text }],
      });
      return z.object({ turnId: z.literal(last.id) }).parse(r).turnId;
    }
    if (idle || thread.status.type === 'systemError') return startTurn(rpc, threadId, text);
  } else if (op === 'goal' && idle && !goal && text) {
    mark();
    await setGoal('active', text);
    return nextGoalTurn(rpc, c, last?.id, valid);
  } else if (op === 'resume' && idle) {
    if (goal?.status === 'paused') {
      mark();
      await setGoal('active');
      return nextGoalTurn(rpc, c, last?.id, valid);
    }
    if (!goal && last?.status === 'interrupted') return startTurn(rpc, threadId, text);
  } else if ((op === 'pause' || op === 'stop') && running) {
    mark();
    if (goal?.status === 'active') {
      await setGoal('paused');
      const after = await snapshot(rpc, c);
      if (
        !valid() ||
        after.last?.id !== last.id ||
        after.goal?.status !== 'paused' ||
        after.waiting
      )
        throw Error('State changed');
      if (after.last.status !== 'inProgress') return;
    }
    await rpc.request('turn/interrupt', { threadId, turnId: last.id });
    for (let n = 0; n < 15 && valid(); n++) {
      const after = await snapshot(rpc, c);
      if (after.last?.id !== last.id) break;
      if (after.last.status === 'interrupted' && after.thread.status.type === 'idle') return;
      await wait(200);
    }
  }
  throw Error('Unconfirmed operation');
}
