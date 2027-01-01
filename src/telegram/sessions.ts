import { reserved } from './menu';
import { randomBytes, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { fingerprint } from '../codex/desktop/recovery';
import { sharedDesktop } from '../codex/desktop/service';
import { threadSchema, DesktopTask } from '../codex/desktop/tasks';
import type { Rpc } from '../codex/desktop/session';
import { TelegramFault, type Update } from './api';
import { finalMessage, finalParts } from './final';
import { join, styled, type Message } from './format';
import type { TelegramText } from './text';

// Only routing data survives a restart. Neither Telegram input nor model
// output belongs in local settings, logs, or callback_data.
export const followSchema = z.object({
  thread: z.string().min(1),
  project: z.string().min(1),
  turn: z.string().min(1),
  account: z.string().min(1),
  reply: z.int().nonnegative(),
  sent: z.int().nonnegative(),
  digest: z.string().optional(),
});
export type Follow = z.infer<typeof followSchema>;
type Link = NonNullable<ReturnType<typeof sharedDesktop.connection>>;
type Entry = {
  task: DesktopTask;
  turn?: string;
  operation: DesktopTask['operation'];
  label: string;
  unloaded: boolean;
  question?: string;
  expires: number;
};
type Context = {
  bot: number;
  owner: number;
  enabled: () => boolean;
  current: () => boolean;
  words: () => TelegramText;
  follows: Follow[];
  save: () => void;
  send: (content: Message, replyTo?: number) => Promise<number>;
  verify: (link: Link) => Promise<{ current: () => boolean; user: string } | undefined>;
  write: (
    task: DesktopTask,
    action: (rpc: Rpc, valid: () => boolean) => Promise<boolean>,
  ) => Promise<boolean>;
  requests: (task: DesktopTask, current: () => boolean) => Promise<void>;
};

export const threadInfo = z.object({
  thread: threadSchema.extend({
    projectId: z.string().nullish(),
    name: z.string().nullish(),
    createdAt: z.number().optional(),
    canAcceptDirectInput: z.boolean().nullish(),
    parentThreadId: z.string().nullish(),
    attachedToThreadId: z.string().nullish(),
  }),
});
const page = z.object({
  data: z.array(
    z.object({
      id: z.string(),
      status: z.string(),
      items: z
        .array(
          z.preprocess(
            (raw) => {
              if (raw && typeof raw === 'object' && 'type' in raw && raw.type !== 'agentMessage')
                return { type: raw.type };
              return raw;
            },
            z.object({
              type: z.string(),
              text: z.string().nullish(),
              phase: z.string().nullish(),
              delivery: z.string().nullish(),
              questions: z.array(z.unknown()).nullish(),
            }),
          ),
        )
        .optional(),
    }),
  ),
  nextCursor: z.string().nullish(),
});
type Turn = z.infer<typeof page>['data'][number];

const nonce = () => 'ot.' + randomBytes(15).toString('base64url');
const timeout = 300000;
export const direct = (thread: z.infer<typeof threadInfo>['thread']) =>
  !thread.parentThreadId && !thread.attachedToThreadId && thread.canAcceptDirectInput !== false;
export async function read(rpc: Rpc, threadId: string) {
  const { thread } = threadInfo.parse(
    await rpc.request('thread/read', { threadId, includeTurns: false }),
  );
  if (thread.id !== threadId) throw Error('Thread changed');
  return thread;
}
const held = () => sharedDesktop.automation?.heldSessions?.() ?? [];
export function registered(task: DesktopTask, link: Link) {
  if (task.status.type !== 'notLoaded') return link.index.tasks.get(task.threadId) === task;
  return (
    task.scope === link.index.scope &&
    held().some(
      (mark) =>
        mark.thread === task.threadId &&
        mark.turn === task.turnId &&
        mark.project === fingerprint(task.cwd),
    )
  );
}
async function latest(rpc: Rpc, threadId: string) {
  return z.object({ data: threadSchema.shape.turns.unwrap().max(1) }).parse(
    await rpc.request('thread/turns/list', {
      threadId,
      limit: 1,
      sortDirection: 'desc',
      itemsView: 'full',
      deferImages: true,
    }),
  ).data[0];
}
async function heldTasks(link: Link) {
  const tasks: DesktopTask[] = [];
  for (const mark of held()) {
    if (link.index.tasks.has(mark.thread)) continue;
    try {
      const thread = await read(link.rpc, mark.thread);
      if (
        !direct(thread) ||
        thread.status.type !== 'notLoaded' ||
        fingerprint(thread.cwd) !== mark.project
      )
        continue;
      const turn = await latest(link.rpc, thread.id);
      if (turn?.id !== mark.turn || turn.status === 'inProgress') continue;
      tasks.push(new DesktopTask(link.index.scope, { ...thread, turns: [turn] }));
    } catch {
      /* A removed conversation cannot be selected. */
    }
  }
  return tasks;
}
const phase = {
  question: 'question',
  approval: 'approval',
  both: 'waiting',
  running: 'active',
  paused: 'paused',
  failed: 'error',
  complete: 'done',
  idle: 'idle',
} as const;
export function sessionState(task: DesktopTask, words: TelegramText) {
  if (task.status.type === 'notLoaded') return words.held;
  return words[phase[task.summary().phase]];
}
export function finalText(turn: Turn) {
  // A completed turn may contain many progress messages, tool outputs and
  // questions. Older servers omit phase on the terminal assistant message.
  const last = turn.items?.findLast((i) => i.type === 'agentMessage' || i.type === 'userMessage');
  if (
    turn.status !== 'completed' ||
    last?.type !== 'agentMessage' ||
    last.questions?.length ||
    last.delivery === 'async' ||
    (last.phase != null && last.phase !== 'final_answer')
  )
    return;
  return last.text?.trim();
}
export class Sessions {
  private choices = new Map<string, Entry & { menu: number }>();
  private prompts = new Map<number, Entry & { created: number }>();
  private pages = new WeakMap<Follow, { turn: string; cursor: string }>();
  private retry = new WeakMap<Follow, number>();
  private delivering = new Set<Follow>();
  constructor(private ctx: Context) {}
  private valid(entry: Entry, link: Link) {
    const t = entry.task;
    return (
      this.ctx.current() &&
      this.ctx.enabled() &&
      Date.now() < entry.expires &&
      sharedDesktop.connection()?.index === link.index &&
      registered(t, link) &&
      entry.unloaded === (t.status.type === 'notLoaded') &&
      (!entry.unloaded || !link.index.tasks.has(t.threadId)) &&
      t.turnId === entry.turn &&
      t.operation === entry.operation &&
      t.questionId === entry.question
    );
  }
  follow(t: Pick<DesktopTask, 'threadId' | 'cwd'>, turn: string, reply: number, user: string) {
    const c = this.ctx;
    const prior = c.follows.find(
      (w) => w.thread === t.threadId && w.turn === turn && w.account === fingerprint(user),
    );
    if (prior) {
      if (!reply) return;
      prior.reply = reply;
    } else
      c.follows.push({
        thread: t.threadId,
        project: fingerprint(t.cwd),
        turn,
        account: fingerprint(user),
        reply,
        sent: 0,
      });
    c.save();
  }
  private async list(link: Link, current: () => boolean) {
    for (const [k, e] of this.choices) if (!this.valid(e, link)) this.choices.delete(k);
    const w = this.ctx.words();
    const tasks = [...(await heldTasks(link)), ...link.index.tasks.values()].sort(
      (a, b) => Number(b.waiting) - Number(a.waiting),
    );
    let count = 0;
    for (let start = 0; start < tasks.length && current(); start += 8) {
      const entries = await Promise.all(
        tasks.slice(start, start + 8).map(async (task) => {
          const thread = await read(link.rpc, task.threadId).catch(() => undefined);
          if (
            !thread ||
            thread.cwd !== task.cwd ||
            !direct(thread) ||
            !registered(task, link) ||
            thread.status.type !== task.status.type
          )
            return;
          const title =
            thread.name?.replace(/\s+/g, ' ').trim() ||
            (thread.createdAt && new Date(thread.createdAt * 1000).toLocaleString());
          const project = task.summary().project.replace(/\s+/g, ' ');
          const label = project + (title ? ' · ' + Array.from(title).slice(0, 90).join('') : '');
          return {
            task,
            label,
            question: task.questionId,
            unloaded: task.status.type === 'notLoaded',
            turn: task.turnId,
            operation: task.operation,
            expires: Date.now() + timeout,
          };
        }),
      );
      const lines: Message[] = [],
        buttons = [],
        choices = [];
      for (const entry of entries) {
        if (!entry) continue;
        const number = String(++count);
        const key = nonce();
        lines.push(join('\n', styled(number + '. ' + entry.label), sessionState(entry.task, w)));
        buttons.push({
          text: number + ' · ' + Array.from(entry.label).slice(0, 38).join(''),
          callback_data: key,
        });
        choices.push({ entry, key });
      }
      if (!current()) return;
      if (!choices.length) continue;
      const menu = await this.ctx.send({
        ...join('\n\n', styled(w.sessions), ...lines, w.choose),
        buttons: [...buttons, { text: w.menu, callback_data: 'qw:menu' }],
      });
      if (!current()) return;
      for (const { key, entry } of choices) this.choices.set(key, { ...entry, menu });
    }
    if (!count && current()) await this.ctx.send(styled(tasks.length ? w.unavailable : w.empty));
  }
  private async select(link: Link, entry: Entry, current: () => boolean, user: string) {
    const { task: t, label } = entry,
      c = this.ctx,
      w = c.words();
    const running = t.operation === 'inProgress' && t.status.type === 'active';
    const decision = t.pending.size || t.status.activeFlags?.length;
    const created = Date.now();
    const prompt = await c.send({
      ...join(
        '\n\n',
        styled(label),
        sessionState(t, w),
        decision ? w.useCard : w.compose,
        running && w.following,
      ),
      forceReply: !decision,
    });
    if (!current() || (link.index.tasks.get(t.threadId) !== t && !entry.unloaded)) return;
    if (running && entry.turn) this.follow(t, entry.turn, prompt, user);
    if (!this.valid(entry, link)) return;
    if (decision) await c.requests(t, current);
    else this.prompts.set(prompt, { ...entry, created, expires: created + timeout });
  }
  private async command(link: Link, entry: Entry, text: string, reply: number, user: string) {
    const t = entry.task,
      threadId = t.threadId;
    return this.ctx.write(t, async (rpc, valid) => {
      const thread = await read(rpc, threadId);
      if (
        !direct(thread) ||
        thread.cwd !== t.cwd ||
        thread.status.type !== t.status.type ||
        thread.status.activeFlags?.length ||
        t.pending.size ||
        t.status.activeFlags?.length
      )
        return false;
      const last = await latest(rpc, threadId);
      if (
        last?.id !== entry.turn ||
        last?.status !== entry.operation ||
        !valid() ||
        !this.valid(entry, link) ||
        t.pending.size ||
        t.status.activeFlags?.length
      )
        return false;
      const input = {
        threadId,
        clientUserMessageId: randomUUID(),
        input: [{ type: 'text', text }],
      };
      let turn: string;
      if (t.status.type === 'active' && entry.operation === 'inProgress' && entry.turn) {
        const result = await rpc.request('turn/steer', { ...input, expectedTurnId: entry.turn });
        turn = z.object({ turnId: z.literal(entry.turn) }).parse(result).turnId;
      } else if (
        entry.operation !== 'inProgress' &&
        ['idle', 'systemError', 'notLoaded'].includes(t.status.type)
      ) {
        if (t.status.type === 'notLoaded') {
          // A reminder only locates the conversation. Reattach exclusively for
          // an explicit reply, and recheck in case Codex started work itself.
          const resumed = threadInfo.parse(
            await rpc.request('thread/resume', { threadId, excludeTurns: true }),
          ).thread;
          if (resumed.id !== threadId || resumed.cwd !== t.cwd || !direct(resumed) || !valid())
            return false;
          const now = await read(rpc, threadId),
            after = await latest(rpc, threadId);
          if (
            !valid() ||
            !direct(now) ||
            now.cwd !== t.cwd ||
            !['idle', 'systemError'].includes(now.status.type) ||
            now.status.activeFlags?.length ||
            after?.id !== entry.turn ||
            after?.status !== entry.operation ||
            Date.now() >= entry.expires
          )
            return false;
        }
        const result = await rpc.request('turn/start', input);
        turn = z.object({ turn: z.object({ id: z.string().min(1) }) }).parse(result).turn.id;
        if (turn === entry.turn) return false;
      } else return false;
      if (!valid()) throw Error('Session changed');
      this.follow(t, turn, reply, user);
      return true;
    });
  }
  matches(u: Update) {
    const m = u.message;
    return !!(
      (m?.text?.trim() === '/oturumlar' && !m.reply_to_message) ||
      u.callback_query?.data?.startsWith('ot.') ||
      (m?.reply_to_message && this.prompts.has(m.reply_to_message.message_id))
    );
  }
  async handle(u: Update, openList = false) {
    const m = u.message,
      cb = u.callback_query,
      c = this.ctx,
      w = c.words();
    const list = openList || (m?.text?.trim() === '/oturumlar' && !m.reply_to_message);
    const key = cb?.data?.startsWith('ot.') ? cb.data : undefined;
    const target = cb?.message ?? m?.reply_to_message;
    const prompt = m && target && this.prompts.get(target.message_id);
    if (!list && !key && !prompt) return false;
    if (m && Math.abs(Date.now() - m.date * 1000) >= 60000) return true;
    if (!c.enabled()) {
      await c.send(styled(w.sessionsOff));
      return true;
    }
    if (
      !list &&
      (!target || target.from?.id !== c.bot || !target.from.is_bot || target.chat.id !== c.owner)
    )
      return true;
    const link = sharedDesktop.connection();
    if (list && !link && sharedDesktop.automationStatus?.().state === 'waitingQuota') {
      const parked = sharedDesktop.automation?.parkedSessions() ?? [];
      const lines = parked.map((label, i) => String(i + 1) + '. ' + (label ?? w.paused));
      for (const notice of sharedDesktop.automation?.decisionNotices() ?? [])
        lines.push([notice.label, w.held].filter(Boolean).join(' · '));
      await c.send(join('\n', styled(w.sessions), ...lines, w.parked));
      return true;
    }
    const scope = link && (await c.verify(link));
    if (!link || !scope?.current()) {
      await c.send(styled(w.disconnected));
      return true;
    }
    if (list) await this.list(link, scope.current);
    else if (key) {
      const entry = this.choices.get(key);
      if (!entry || entry.menu !== target?.message_id || !this.valid(entry, link))
        await c.send(styled(w.stale));
      else {
        this.choices.delete(key);
        await this.select(link, entry, scope.current, scope.user);
      }
    } else if (prompt && m && target) {
      const text = m.text?.trim();
      if (!text || reserved.test(text) || m.date * 1000 < prompt.created - 1000) return true;
      this.prompts.delete(target.message_id);
      let result = w.stale;
      if (this.valid(prompt, link)) {
        try {
          if (await this.command(link, prompt, text, m.message_id, scope.user)) result = w.queued;
        } catch {
          result = w.check;
        }
      }
      await c.send(join('\n', styled(result), prompt.label), m.message_id);
    }
    return true;
  }
  following(task: DesktopTask, user: string) {
    return (
      this.ctx.enabled() &&
      this.ctx.follows.some(
        (w) =>
          w.thread === task.threadId &&
          w.turn === task.turnId &&
          w.account === fingerprint(user) &&
          w.project === fingerprint(task.cwd),
      )
    );
  }
  async tick(link: Link, current: () => boolean, user: string) {
    const c = this.ctx;
    for (const [k, entry] of this.choices) if (!this.valid(entry, link)) this.choices.delete(k);
    for (const [k, entry] of this.prompts) if (!this.valid(entry, link)) this.prompts.delete(k);
    if (!c.enabled()) return;
    for (const watch of [...c.follows]) {
      if (!current()) return;
      const live = link.index.tasks.get(watch.thread);
      if (
        watch.account !== fingerprint(user) ||
        this.delivering.has(watch) ||
        Date.now() < (this.retry.get(watch) ?? 0) ||
        (live?.turnId === watch.turn && live.operation === 'inProgress')
      )
        continue;
      this.delivering.add(watch);
      try {
        await this.finish(watch, link, current);
      } catch (e) {
        this.retry.set(
          watch,
          Date.now() + 1000 * Math.max(5, e instanceof TelegramFault ? e.retry : 0),
        );
      } finally {
        this.delivering.delete(watch);
      }
    }
  }
  private async finish(watch: Follow, link: Link, current: () => boolean) {
    const c = this.ctx,
      w = c.words(),
      turn = watch.turn;
    const valid = () =>
      current() && c.enabled() && c.follows.includes(watch) && watch.turn === turn;
    const state = sharedDesktop.automationStatus?.().state;
    if (sharedDesktop.automation?.recoveringTurn?.(watch.thread, watch.turn)) return;
    if (state === 'switching' || state === 'waitingQuota' || state === 'recovering') return;

    const thread = await read(link.rpc, watch.thread);
    if (!valid() || fingerprint(thread.cwd) !== watch.project) return;
    // Read at most one history page per scan so an old subscription can't
    // hold up other sessions and approval cards.
    const previous = this.pages.get(watch);
    const cursor = previous?.turn === turn ? previous.cursor : undefined;
    const history = page.parse(
      await link.rpc.request('thread/turns/list', {
        threadId: watch.thread,
        limit: 5,
        sortDirection: 'desc',
        itemsView: 'full',
        deferImages: true,
        cursor,
      }),
    );
    const result = history.data.find((t) => t.id === turn);
    this.pages.delete(watch);
    if (!result && history.nextCursor && history.nextCursor !== cursor) {
      this.pages.set(watch, { turn, cursor: history.nextCursor });
      return;
    }
    if (!valid()) return;
    if (!result || result.status === 'inProgress') {
      this.retry.set(watch, Date.now() + 5000);
      return;
    }
    if (sharedDesktop.automation?.recoveringTurn?.(watch.thread, watch.turn)) return;
    const project = thread.cwd.split(/[\\/]/u).filter(Boolean).at(-1)?.replace(/\s+/g, ' ');
    const final = finalText(result);
    const title =
      result.status === 'completed' ? w.final : result.status === 'failed' ? w.error : w.paused;
    const parts = final ? finalParts(final) : [];
    if (!parts.length)
      parts.push(join('', result.status === 'completed' ? w.noFinal : w.checkHelp));
    const digest = fingerprint(parts);
    if (watch.digest && watch.digest !== digest) throw Error('Output changed');
    watch.digest = digest;
    for (; watch.sent < parts.length;) {
      if (!valid()) return;
      const content = finalMessage(title, project, thread.name, parts, watch.sent);
      const task = link.index.tasks.get(watch.thread);
      const key = nonce();
      const offer =
        watch.sent === parts.length - 1 &&
        task &&
        task.turnId === turn &&
        direct(thread) &&
        !task.waiting &&
        task.status.type === 'idle' &&
        task.operation === result.status;
      if (watch.sent === parts.length - 1)
        content.buttons = [
          ...(offer
            ? [
                {
                  text: w.locale === 'tr' ? '✍ Aynı konuşmaya yaz' : '✍ Reply in this chat',
                  callback_data: key,
                },
              ]
            : []),
          { text: w.projects, callback_data: 'qw:projeler' },
          { text: w.menu, callback_data: 'qw:menu' },
        ];
      try {
        const menu = await c.send(content, watch.reply || undefined);
        if (offer && task && task.turnId === turn && valid())
          this.choices.set(key, {
            task,
            turn,
            operation: task.operation,
            unloaded: false,
            menu,
            expires: Date.now() + timeout,
            label: [project, thread.name].filter(Boolean).join(' · '),
          });
      } catch (e) {
        if (!(e instanceof TelegramFault) || e.kind !== 'rejected' || !valid()) throw e;
        // A deleted parent message or rejected entity must not hide a result.
        await c.send({ text: content.text, entities: [] });
      }
      if (!valid()) return;
      watch.sent++;
      c.save();
    }
    c.follows.splice(c.follows.indexOf(watch), 1);
    c.save();
  }
}
