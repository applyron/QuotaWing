import { randomBytes } from 'node:crypto';
import { cardMessage, taskLabel, messageParts, outcomeMessage } from './messages';
import type { TelegramPrefs, telegramEvents } from '../types/telegram';
import { BotApi, privateSender, type Update } from './api';
import { answer, deliver, offers, stillCurrent, type Card, type Offer } from './actions';
import { fingerprint, inspectTask } from '../codex/desktop/recovery';
import { criticalPeriod } from '../codex/desktop/decision';
import { sharedDesktop } from '../codex/desktop/service';
import { managedInstance } from '../codex/desktop/managed';
import { matchesDesktopAccount } from '../codex/desktop/publishQuota';
import { readScope } from '../codex/desktop/session';
import { CodexAccountStore } from '../codex/codexAccountStore';
import { readPendingCodexActivation } from '../codex/codexAdapter/pendingActivation';
import { preferenceKey } from '../codex/accountPreferences';
import { runWithCodexAuthOperationLock } from '../codex/codexAuthOperationLock';
import { runWithCodexSwitchLock } from '../codex/codexSwitchLock';
import type { DesktopTask } from '../codex/desktop/tasks';
import type { TelegramText } from './text';

type Link = NonNullable<ReturnType<typeof sharedDesktop.connection>>;
type Event = (typeof telegramEvents)[number];
export type Receipt = { key: string; message: number; at: number };
type Context = {
  api: BotApi;
  owner: number;
  bot: number;
  current: () => boolean;
  prefs: TelegramPrefs;
  receipts: Receipt[];
  save: () => void;
  text: () => TelegramText;
};
export class Board {
  private cards = new Map<number, Card>();
  private previous = new WeakMap<DesktopTask, string>();
  private previousUser = '';
  private connected = false;
  private lastStatus = 0;
  private processing = false;
  private backlog: string[] = [];
  private nextFlush = 0;
  constructor(private ctx: Context) {}
  private get words() {
    return this.ctx.text();
  }
  private label(t: DesktopTask) {
    return taskLabel(t, this.words, this.ctx.prefs.details);
  }
  private event(e: Event, t?: DesktopTask) {
    if (this.ctx.prefs.events.includes(e))
      this.backlog.push(
        [
          this.words[e],
          t && this.label(t),
          e === 'paused' &&
            t?.goal === 'paused' &&
            this.ctx.prefs.resume &&
            this.ctx.prefs.status &&
            '/status → ' + this.words.resume,
        ]
          .filter(Boolean)
          .join('\n'),
      );
  }
  private async verified(link: Link) {
    const active = await CodexAccountStore.getActiveAccount();
    if (!active || (await readPendingCodexActivation())) return;
    const user = preferenceKey(active);
    const current = () =>
      this.ctx.current() &&
      sharedDesktop.connection()?.index === link.index &&
      managedInstance(link.index.scope, link.install).identity() &&
      matchesDesktopAccount(link.index.scope, active);
    if (current()) return { user, current };
  }
  private async send(text: string, buttons?: { text: string; callback_data: string }[]) {
    const c = this.ctx;
    const parts = messageParts(text);
    const last = parts.pop()!;
    for (const part of parts) {
      if (!c.current()) throw Error('Stopped');
      await c.api.send(c.owner, part, c.prefs.quiet);
    }
    if (!c.current()) throw Error('Stopped');
    return c.api.send(c.owner, last, c.prefs.quiet, buttons);
  }
  private async retire(message: number, text: string) {
    const c = this.ctx;
    this.cards.delete(message);
    try {
      await c.api.closeMessage(c.owner, message, text);
    } catch {
      return;
    }
    const r = c.receipts.find((r) => r.message === message);
    if (r) {
      r.message = 0;
      c.save();
    }
  }
  async clean() {
    for (const r of this.ctx.receipts)
      if (r.message && !this.cards.has(r.message)) await this.retire(r.message, this.words.closed);
  }
  private async present(o: Offer, answers: string[] = []) {
    const c = this.ctx,
      w = this.words;
    const card: Card = {
      offer: o,
      answers,
      created: Date.now(),
      nonce: randomBytes(15).toString('base64url'),
      message: 0,
    };
    const { text, buttons } = cardMessage(card, w, c.prefs.details);
    card.message = await this.send(text, buttons);
    if (!buttons) return;
    if (!c.current() || !stillCurrent(o, Date.now())) {
      await this.retire(card.message, w.closed);
      return;
    }
    const receipt = c.receipts.find((r) => r.key === o.key);
    if (!receipt) throw Error('No receipt');
    receipt.message = card.message;
    receipt.at = card.created;
    c.save();
    this.cards.set(card.message, card);
  }
  private async requests(t: DesktopTask, current: () => boolean, refresh = false) {
    for (const o of offers(t, Date.now())) {
      const e = o.ticket && o.ticket.kind !== 'input' ? 'approval' : 'question';
      if (!current() || !this.ctx.prefs.events.includes(e) || !stillCurrent(o, Date.now()))
        continue;
      if (refresh && this.ctx.prefs.details && o.prompt) {
        const old = this.ctx.receipts.find((r) => r.key === o.key);
        if (old && !old.message && Date.now() - old.at >= 300000)
          this.ctx.receipts.splice(this.ctx.receipts.indexOf(old), 1);
      }
      if (this.reserve(o.key)) await this.present(o);
    }
  }
  private reserve(key: string) {
    const c = this.ctx;
    if (c.receipts.some((r) => r.key === key)) return false;
    if (c.receipts.length >= 2048) {
      const i = c.receipts.findIndex((r) => !r.message);
      if (i < 0) return false;
      c.receipts.splice(i, 1);
    }
    c.receipts.push({ key, message: 0, at: Date.now() });
    c.save();
    return true;
  }
  async tick() {
    if (this.processing || !this.ctx.current()) return;
    const link = sharedDesktop.connection();
    const user = link && (await this.verified(link));
    if (!this.ctx.current()) return;
    for (const [m, card] of this.cards) {
      const o = card.offer;
      if (
        !user ||
        link?.index.tasks.get(o.task.threadId) !== o.task ||
        !stillCurrent(o, Date.now())
      ) {
        const closed =
          Date.now() < o.expires
            ? this.words.closed
            : this.ctx.prefs.status
              ? this.words.refresh
              : this.words.expired;
        await this.retire(
          m,
          user && this.ctx.current() && link?.index.tasks.get(o.task.threadId) === o.task
            ? outcomeMessage(card, this.words, this.ctx.prefs.details, closed)
            : this.words.closed,
        );
      }
    }
    if (!user || !link) {
      if (this.connected && !link) this.event('lost');
      this.connected = false;
    } else {
      this.connected = true;
      if (this.previousUser && this.previousUser !== user.user) this.event('account');
      this.previousUser = user.user;
      const period = criticalPeriod(link.sample, Date.now());
      if (
        period &&
        this.ctx.prefs.events.includes('quota') &&
        this.reserve(fingerprint(user.user, period[0], period[1], Math.floor(period[2] / 60000)))
      )
        this.event('quota');
      for (const t of link.index.tasks.values()) {
        if (!user.current()) continue;
        const state = [t.turnId, t.operation, t.goal, t.status.type].join('/');
        const last = this.previous.get(t);
        this.previous.set(t, state);
        if (last && last !== state) {
          const [, op, goal, status] = last.split('/');
          if (
            (t.operation === 'failed' && op !== 'failed') ||
            (t.status.type === 'systemError' && status !== 'systemError')
          )
            this.event('error', t);
          else if (
            (t.goal === 'paused' && goal !== 'paused') ||
            (t.operation === 'interrupted' && op !== 'interrupted')
          )
            this.event('paused', t);
          else if (
            t.operation === 'completed' &&
            !t.waiting &&
            (op !== 'completed' || last.split('/')[0] !== t.turnId)
          )
            this.event('done', t);
        }
        await this.requests(t, user.current);
      }
    }
    if (!this.backlog.length) return;
    if (this.ctx.prefs.group && !this.nextFlush) {
      this.nextFlush = Date.now() + 2500;
      return;
    }
    if (Date.now() < this.nextFlush) return;
    this.nextFlush = 0;
    const batch = this.backlog.slice(0, this.ctx.prefs.group ? 10 : 1);
    await this.send(batch.join('\n\n'));
    this.backlog.splice(0, batch.length);
  }
  private async status() {
    if (!this.ctx.prefs.status || Date.now() - this.lastStatus < 5000) return;
    this.lastStatus = Date.now();
    const link = sharedDesktop.connection();
    const scope = link && (await this.verified(link));
    if (!link || !scope) return this.send(this.words.disconnected);
    const lines: string[] = [];
    for (const t of link.index.tasks.values()) {
      if (!scope.current()) continue;
      const paused = t.goal === 'paused' && !t.waiting && t.status.type === 'idle';
      if (t.waiting) await this.requests(t, scope.current, true);
      const phase = t.summary().phase;
      const state = (
        {
          question: 'question',
          approval: 'approval',
          both: 'waiting',
          running: 'active',
          paused: 'paused',
          failed: 'error',
          complete: 'done',
          idle: 'idle',
        } as const
      )[phase];
      lines.push(this.words[state] + '\n' + this.label(t));
      if (paused && this.ctx.prefs.resume && t.turnId) {
        const info = await inspectTask(link.rpc, t.threadId);
        if (
          info.data.goal &&
          info.goal?.status === 'paused' &&
          info.turn.id === t.turnId &&
          info.thread.cwd === t.cwd &&
          scope.current()
        ) {
          const key = fingerprint(t.scope, t.threadId, t.turnId, info.data.goal);
          if (![...this.cards.values()].some((c) => c.offer.key === key)) {
            const old = this.ctx.receipts.find((r) => r.key === key);
            if (old && !old.message && Date.now() - old.at > 300000)
              this.ctx.receipts.splice(this.ctx.receipts.indexOf(old), 1);
            if (this.reserve(key))
              await this.present({
                task: t,
                turn: t.turnId,
                key,
                goal: info.data.goal,
                expires: Date.now() + 300000,
              });
          }
        }
      }
      if (lines.length === 10) {
        if (!scope.current()) return;
        await this.send(this.words.status + '\n\n' + lines.join('\n\n'));
        lines.length = 0;
      }
    }
    if (scope.current() && (lines.length || !link.index.tasks.size))
      await this.send(
        lines.length ? this.words.status + '\n\n' + lines.join('\n\n') : this.words.empty,
      );
  }
  async handle(u: Update) {
    const c = this.ctx;
    if (!c.current() || privateSender(u) !== c.owner || this.processing) return;
    const callback = u.callback_query;
    if (callback)
      void c.api.call('answerCallbackQuery', { callback_query_id: callback.id }).catch(() => {});
    if (
      u.message?.text === '/status' &&
      !u.message.reply_to_message &&
      Math.abs(Date.now() - u.message.date * 1000) < 60000
    ) {
      await this.status();
      return;
    }
    const id = callback?.message?.message_id ?? u.message?.reply_to_message?.message_id;
    const card = id && this.cards.get(id);
    if (!card) return;
    const value = answer(card, u, c.bot);
    if (!value) return;
    this.processing = true;
    this.cards.delete(card.message);
    const o = card.offer;
    let outcome = this.words.closed;
    try {
      const link = sharedDesktop.connection();
      if (!link || !stillCurrent(o, Date.now())) return;
      const answers = [...card.answers, value];
      const more =
        o.prompt && 'questions' in o.prompt && answers.length < o.prompt.questions.length;
      const verified = await runWithCodexAuthOperationLock(
        () =>
          runWithCodexSwitchLock(
            async () => {
              const scope = await this.verified(link);
              const valid = () =>
                !!scope?.current() && link.index.tasks.get(o.task.threadId) === o.task;
              if (!valid()) return false;
              const now = await readScope(link.rpc, link.index.scope.instance);
              if (
                !valid() ||
                now?.account !== o.task.scope.account ||
                now.workspace !== o.task.scope.workspace ||
                !stillCurrent(o, Date.now())
              )
                return false;
              return more || deliver(link.rpc, o, answers, valid);
            },
            { acquireTimeoutMs: 3000 },
          ),
        { acquireTimeoutMs: 3000 },
      );
      if (verified) {
        if (more) {
          await this.present(o, answers);
          outcome = this.words.next;
        } else if (o.goal) outcome = this.words.resumed;
        else if (o.prompt && 'decisions' in o.prompt) {
          const label =
            value === 'accept' && o.prompt.kind === 'permission'
              ? this.words.grant
              : this.words[value as 'accept' | 'decline' | 'cancel'];
          outcome = this.words.resolved + ' · ' + label;
        } else outcome = this.words.resolved;
      } else outcome = this.words.check;
    } catch {
      outcome = this.words.check;
    } finally {
      try {
        await this.retire(
          card.message,
          c.current()
            ? outcomeMessage(card, this.words, c.prefs.details, outcome)
            : this.words.closed,
        );
      } finally {
        this.processing = false;
      }
    }
  }
}
