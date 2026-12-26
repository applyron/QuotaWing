import { reserved } from './menu';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { decisionBody, asyncPrompt, ticketPrompt, type Prompt } from '../codex/desktop/prompts';
import type { Pending, DesktopTask } from '../codex/desktop/tasks';
import { fingerprint, inspectTask, activatePausedGoal } from '../codex/desktop/recovery';
import type { Rpc } from '../codex/desktop/session';
import type { Update } from './api';

export type Offer = {
  task: DesktopTask;
  turn: string;
  key: string;
  ticket?: Pending;
  question?: string;
  prompt?: Prompt;
  goal?: string;
  expires: number;
};
export type Card = {
  offer: Offer;
  nonce: string;
  message: number;
  answers: string[];
  created: number;
};
export function offers(task: DesktopTask, now: number) {
  const result: Offer[] = [];
  if (!task.turnId) return result;
  const turn = task.turnId;
  const key = (...args: unknown[]) =>
    fingerprint(task.scope.account, task.scope.workspace, task.cwd, task.threadId, turn, ...args);
  for (const p of task.pending.values()) {
    if (!task.canReply(p, task.scope, now)) continue;
    result.push({
      task,
      turn,
      key: key(p.kind, p.itemId, p.requestId),
      ticket: p,
      prompt: ticketPrompt(p),
      expires: Math.min(now + 300000, p.deadline ?? Infinity),
    });
  }
  if (task.questionId && !task.pending.size)
    result.push({
      task,
      turn,
      key: key('async', task.questionId),
      question: task.questionId,
      prompt: asyncPrompt(task),
      expires: now + 300000,
    });
  return result;
}
export function stillCurrent(o: Offer, now: number) {
  return now < o.expires && pending(o, now);
}
export function pending(o: Offer, now: number) {
  const t = o.task;
  if (t.turnId !== o.turn) return false;
  if (o.ticket) return t.canReply(o.ticket, t.scope, now);
  if (o.goal) return t.goal === 'paused' && t.status.type === 'idle' && !t.waiting;
  return (
    !!o.question &&
    t.questionId === o.question &&
    !t.pending.size &&
    ((t.operation === 'inProgress' && t.status.type === 'active') ||
      (t.operation === 'completed' && t.status.type === 'idle'))
  );
}
export function page(card: Card) {
  const p = card.offer.prompt;
  if (p && 'questions' in p) {
    const q = p.questions[card.answers.length];
    return { labels: q.choices, title: q.title, free: q.free };
  }
  return { labels: p && 'decisions' in p ? p.decisions : ['resume'], title: '', free: false };
}
export function answer(card: Card, u: Update, bot: number) {
  const p = page(card);
  const callback = u.callback_query;
  if (callback) {
    if (callback.message?.message_id !== card.message || callback.message.from?.id !== bot) return;
    return p.labels.find((_, i) => callback.data === card.nonce + '.' + i);
  }
  const msg = u.message,
    reply = msg?.reply_to_message;
  if (
    !msg ||
    !reply ||
    reply.message_id !== card.message ||
    reply.from?.id !== bot ||
    reply.chat.id !== msg.chat.id ||
    msg.date * 1000 < card.created - 1000 ||
    !p.free
  )
    return;
  const text = msg.text?.trim();
  if (
    !text ||
    reserved.test(text) ||
    Array.from(text).some((c) => c.charCodeAt(0) < 32 && c !== '\n' && c !== '\t')
  )
    return;
  return text;
}
type Channel = Rpc & { respond(id: number | string, result: unknown): void };
export async function deliver(rpc: Channel, o: Offer, answers: string[], guard: () => boolean) {
  const t = o.task,
    threadId = t.threadId;
  const valid = () => guard() && stillCurrent(o, Date.now());
  if (!valid()) return false;
  if (o.goal) {
    const state = await inspectTask(rpc, threadId);
    if (
      !valid() ||
      state.data.goal !== o.goal ||
      state.goal?.status !== 'paused' ||
      state.thread.cwd !== t.cwd ||
      state.thread.status.type !== 'idle' ||
      state.turn.id !== o.turn ||
      state.data.waiting ||
      !['interrupted', 'completed'].includes(state.turn.status) ||
      answers[0] !== 'resume'
    )
      return false;
    return activatePausedGoal(rpc, threadId, 'user');
  }
  if (!o.prompt) return false;
  const body = decisionBody(o.prompt, answers);
  if (!body) return false;
  if (o.ticket) {
    const id = o.ticket.requestId;
    rpc.respond(id, body);
    for (let i = 0; i < 50; i++) {
      await delay(100);
      if (!guard()) return false;
      if (t.wasResolved(o.ticket)) return true;
      if (!valid()) return false;
    }
    return false;
  }
  const state = await inspectTask(rpc, threadId);
  if (
    !valid() ||
    state.thread.cwd !== t.cwd ||
    state.turn.id !== o.turn ||
    state.turn.status !== t.operation ||
    state.thread.status.type !== t.status.type ||
    state.thread.status.activeFlags?.length ||
    (state.goal && state.goal.status !== 'active')
  )
    return false;
  const items = state.turn.items;
  const last = items?.findLast((i) => i.type === 'userMessage' || !!i.questions?.length);
  if (last?.id !== o.question || last?.type !== 'agentMessage') {
    // The live server can omit all current items. Only steer an observed, still active turn.
    if (!items || items.length || !t.observedStart || t.operation !== 'inProgress') return false;
  }
  const payload = { threadId, clientUserMessageId: randomUUID(), input: [body] };
  if (t.operation === 'inProgress') {
    const r = await rpc.request('turn/steer', { ...payload, expectedTurnId: o.turn });
    return z.object({ turnId: z.literal(o.turn) }).safeParse(r).success;
  }
  if (t.operation !== 'completed' || !valid()) return false;
  const r = await rpc.request('turn/start', payload);
  const started = z.object({ turn: z.object({ id: z.string().min(1) }) }).safeParse(r).data;
  return !!started && started.turn.id !== o.turn;
}
