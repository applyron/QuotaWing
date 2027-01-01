import { Panel } from './panel';
import { Reports, tracking, watched, type Tracking } from './reports';
import { randomBytes } from 'node:crypto';
import { menu, menuAction } from './menu';
import { accountPage } from './accounts';
import { Sessions, registered, sessionState, type Follow } from './sessions';
import { getQuitIntent } from '../utils/quitIntent';
import { logger } from '../utils/logger';
import {
  cardMessage,
  taskLabel,
  summary,
  notification,
  outcomeMessage,
  type Result,
} from './messages';
import type { TelegramPrefs, telegramEvents } from '../types/telegram';
import { join, styled, messageParts, type Message } from './format';
import { BotApi, TelegramFault, privateSender, type Update } from './api';
import { answer, deliver, offers, pending, stillCurrent, type Card, type Offer } from './actions';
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
  follows?: Follow[];
  tracking?: Tracking;
  save: () => void;
  text: () => TelegramText;
  failed?: () => void;
};
type DisplayedCard = Card & { interactive: boolean; replyOnly: boolean };
export class Board {
  private cards = new Map<number, DisplayedCard>();
  private previous = new WeakMap<DesktopTask, string>();
  private previousUser = '';
  private connected = false;
  private lastStatus = 0;
  private processing = false;
  private backlog: Message[] = [];
  private nextFlush = 0;
  private sending = new Set<string>();
  private retries = new Map<string, { after: number; delay: number }>();
  private sessions: Sessions;
  private panel: Panel;
  private reports: Reports;
  constructor(private ctx: Context) {
    this.reports = new Reports(ctx.tracking ?? tracking.parse({}));
    this.panel = new Panel({
      ...ctx,
      tracking: this.reports.prefs,
      words: ctx.text,
      send: (msg) => this.send(msg),
      write: (index, run) =>
        this.withTask(
          undefined,
          async (_rpc, valid) => {
            if (sharedDesktop.connection()?.index !== index) return false;
            await run(valid);
            return valid();
          },
          false,
          index,
        ),
      mark: (link) => managedInstance(link.index.scope, link.install).markManual(),
      unfollow: (key) => {
        const list = ctx.follows;
        if (!list) return;
        for (const f of [...list])
          if (!f.reply && (!key || f.project === key)) list.splice(list.indexOf(f), 1);
      },
      follow: (chat, turn, reply, user) =>
        this.sessions.follow({ threadId: chat.id, cwd: chat.cwd }, turn, reply, user),
    });
    this.sessions = new Sessions({
      bot: ctx.bot,
      owner: ctx.owner,
      enabled: () => ctx.prefs.details && ctx.prefs.status,
      current: ctx.current,
      words: ctx.text,
      follows: ctx.follows ?? [],
      save: ctx.save,
      send: (message, reply) => this.send(message, reply),
      verify: (link) => this.verified(link),
      write: (task, action) => this.withTask(task, action, true),
      requests: (task, current) => this.requests(task, current, true),
    });
  }
  private async withTask(
    task: DesktopTask | undefined,
    action: (rpc: Link['rpc'], valid: () => boolean) => Promise<boolean>,
    allowHeld = false,
    index?: Link['index'],
  ) {
    const options = { acquireTimeoutMs: 3000 };
    return runWithCodexAuthOperationLock(
      () =>
        runWithCodexSwitchLock(async () => {
          const link = sharedDesktop.connection();
          if (!link) return false;
          const expected = task?.scope ?? index?.scope;
          if (!expected) return false;
          const scope = await this.verified(link);
          const valid = () =>
            !!scope?.current() &&
            (task
              ? allowHeld
                ? registered(task, link)
                : link.index.tasks.get(task.threadId) === task
              : link.index === index);
          if (!valid()) return false;
          const now = await readScope(link.rpc, link.index.scope.instance);
          if (!valid() || now?.account !== expected.account || now.workspace !== expected.workspace)
            return false;
          return action(link.rpc, valid);
        }, options),
      options,
    );
  }
  private get words() {
    return this.ctx.text();
  }
  private label(t: DesktopTask) {
    return taskLabel(t, this.words, this.ctx.prefs.details);
  }
  private event(e: Event, t?: DesktopTask) {
    if (!this.ctx.prefs.events.includes(e)) return;
    const item = notification(e, this.words, t && this.label(t));
    if (e === 'error' || e === 'lost') this.backlog.unshift(item);
    else this.backlog.push(item);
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
  private async send(content: Message, replyTo?: number) {
    const c = this.ctx;
    let id = 0;
    for (const part of messageParts(content)) {
      if (!c.current()) throw Error('Stopped');
      id = await c.api.send(c.owner, part, c.prefs.quiet, replyTo);
      replyTo ??= id;
    }
    return id;
  }
  private async retire(message: number, content: Message, replyOnly = false) {
    const c = this.ctx;
    this.cards.delete(message);
    try {
      await c.api.editMessage(c.owner, message, content);
    } catch (error) {
      // Some clients' standalone ForceReply messages cannot be edited.
      if (
        !replyOnly ||
        !(error instanceof TelegramFault) ||
        error.kind !== 'rejected' ||
        !c.current()
      )
        return;
      await c.api.send(c.owner, content, true, message);
    }
    const r = c.receipts.find((r) => r.message === message);
    if (r) {
      r.message = 0;
      c.save();
    }
  }
  async clean() {
    for (const r of this.ctx.receipts)
      if (r.message && !this.cards.has(r.message))
        await this.retire(r.message, notification('closed', this.words));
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
    const content = cardMessage(card, w, c.prefs.details);
    let interactive = !!(content.buttons?.length || content.forceReply);
    let replyOnly = !!content.forceReply && !content.buttons?.length;
    try {
      card.message = await this.send(content);
    } catch (error) {
      if (
        !(error instanceof TelegramFault) ||
        error.kind !== 'rejected' ||
        !c.current() ||
        !stillCurrent(o, Date.now())
      )
        throw error;
      // A formatting error must not hide the request. No remote control is
      // valid without the complete original context.
      logger.warn('Telegram rejected a card, sending a plain notice');
      const title = o.goal
        ? w.paused
        : o.ticket && o.ticket.kind !== 'input'
          ? w.approval
          : w.question;
      card.message = await this.send({ text: title + '\n' + w.local, entities: [] });
      interactive = replyOnly = false;
    }
    if (!c.current() || !pending(o, Date.now()) || (interactive && Date.now() >= o.expires)) {
      await this.retire(card.message, notification('closed', w), replyOnly);
      return;
    }
    if (!answers.length) this.reserve(o.key, card.message, o.expires - 300000);
    else {
      // Subsequent questions share the original five-minute deadline.
      const receipt = c.receipts.find((r) => r.key === o.key);
      if (!receipt) throw Error('No receipt');
      receipt.message = card.message;
      c.save();
    }
    this.cards.set(card.message, { ...card, interactive, replyOnly });
  }
  // Deduplicate concurrent scans in memory. A persistent receipt requires a
  // Telegram message ID. Failed sends stay retryable, including across restart.
  private async once(key: string, send: () => Promise<void>) {
    const retry = this.retries.get(key);
    if (
      this.sending.has(key) ||
      (this.ctx.receipts.length >= 2048 && this.ctx.receipts.every((r) => r.message)) ||
      this.ctx.receipts.some((r) => r.key === key) ||
      (retry && Date.now() < retry.after)
    )
      return;
    this.sending.add(key);
    try {
      await send();
      this.retries.delete(key);
      if (this.ctx.receipts.some((r) => r.key === key))
        logger.info('Telegram accepted a notification');
    } catch (error) {
      const delay = Math.max(
        Math.min(60, (retry?.delay ?? 1) * 2),
        error instanceof TelegramFault ? error.retry : 0,
      );
      this.retries.set(key, { after: Date.now() + delay * 1000, delay });
      logger.warn('Telegram notification retry in ' + delay + 's');
      this.ctx.failed?.();
    } finally {
      this.sending.delete(key);
    }
  }
  private async notice(key: string, message: Message) {
    await this.once(key, async () => {
      await this.send(message);
      this.reserve(key);
    });
  }
  private async requests(t: DesktopTask, current: () => boolean, refresh = false) {
    const offered = new Set<string>();
    for (const o of offers(t, Date.now())) {
      const e = o.ticket && o.ticket.kind !== 'input' ? 'approval' : 'question';
      if (!current() || !this.ctx.prefs.events.includes(e) || !stillCurrent(o, Date.now()))
        continue;
      offered.add(e);
      if (refresh && this.ctx.prefs.details && o.prompt) {
        const old = this.ctx.receipts.find((r) => r.key === o.key);
        if (old && !old.message && Date.now() - old.at >= 300000)
          this.ctx.receipts.splice(this.ctx.receipts.indexOf(old), 1);
      }
      await this.once(o.key, () => this.present(o));
    }
    // An already-running thread may expose flags but no actionable server
    // request after reconnect. Never synthesize a reply or approval button.
    for (const flag of new Set(t.status.activeFlags)) {
      const event = flag === 'waitingOnApproval' ? 'approval' : 'question';
      if (!current() || offered.has(event) || !this.ctx.prefs.events.includes(event)) continue;
      const key = fingerprint(t.scope.account, t.scope.workspace, t.threadId, t.turnId, flag);
      await this.notice(
        key,
        join('\n', notification(event, this.words, this.label(t)), this.words.local),
      );
    }
  }
  private reserve(key: string, message = 0, at = Date.now()) {
    const c = this.ctx;
    if (c.receipts.some((r) => r.key === key)) return false;
    if (c.receipts.length >= 2048) {
      const i = c.receipts.findIndex((r) => !r.message);
      if (i < 0) return false;
      c.receipts.splice(i, 1);
    }
    c.receipts.push({ key, message, at });
    c.save();
    return true;
  }
  private async offerResume(t: DesktopTask, link: Link, current: () => boolean) {
    const { prefs, receipts } = this.ctx;
    if (
      !prefs.status ||
      !prefs.resume ||
      !t.turnId ||
      t.goal !== 'paused' ||
      t.waiting ||
      t.status.type !== 'idle'
    )
      return false;
    const info = await inspectTask(link.rpc, t.threadId).catch(() => undefined);
    if (
      !info?.data.goal ||
      info.goal?.status !== 'paused' ||
      info.data.waiting ||
      info.thread.status.type !== 'idle' ||
      !['interrupted', 'completed'].includes(info.turn.status) ||
      info.turn.id !== t.turnId ||
      info.thread.cwd !== t.cwd ||
      !current() ||
      link.index.tasks.get(t.threadId) !== t
    )
      return false;
    const key = fingerprint(t.scope, t.threadId, t.turnId, info.data.goal);
    const old = receipts.find((r) => r.key === key);
    if (old && !old.message && Date.now() - old.at >= 300000)
      receipts.splice(receipts.indexOf(old), 1);
    if (old && receipts.includes(old)) return !!old.message;
    const turn = t.turnId,
      goal = info.data.goal;
    await this.once(key, () =>
      this.present({
        task: t,
        turn,
        key,
        goal,
        expires: Date.now() + 300000,
      }),
    );
    return true;
  }
  private result(card: DisplayedCard, outcome: Result, selection?: string) {
    const { details, status } = this.ctx.prefs;
    return outcomeMessage(card, this.words, details, outcome, status, selection);
  }
  async tick() {
    if (this.processing || !this.ctx.current()) return;
    this.panel.prune();
    const link = sharedDesktop.connection();
    const user = link && (await this.verified(link));
    if (!this.ctx.current()) return;
    for (const [m, card] of this.cards) {
      const o = card.offer;
      const now = Date.now();
      const same = user?.current() && link?.index.tasks.get(o.task.threadId) === o.task;
      const waiting = same && pending(o, now);
      if (waiting && (!card.interactive || now < o.expires)) continue;
      await this.retire(
        m,
        same
          ? this.result(card, waiting ? 'expired' : 'closed')
          : notification('closed', this.words),
        card.replyOnly,
      );
    }
    // Rotation may finish between scans. These non-interactive reminders
    // only include a project label when details are explicitly enabled.
    for (const { key, decision, label } of sharedDesktop.automation?.decisionNotices() ?? []) {
      if (
        !this.ctx.prefs.events.some(
          (e) => (e === 'question' || e === 'approval') && (decision === 'both' || e === decision),
        )
      )
        continue;
      await this.notice(
        key,
        join(
          '\n',
          styled(this.words.held),
          this.ctx.prefs.details && label && '📁 ' + label.replace(/[\r\n]/g, ' '),
          this.words.heldHelp,
        ),
      );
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
        const changed = last && last.split('/')[0] !== t.turnId;
        if (
          this.ctx.prefs.status &&
          this.ctx.prefs.details &&
          watched(this.reports.prefs, t.cwd) &&
          t.turnId &&
          (t.operation === 'inProgress' || (changed && t.operation === 'completed'))
        )
          this.sessions.follow(t, t.turnId, 0, user.user);
        if (last && last !== state) {
          const following = this.sessions.following(t, user.user);
          const [, op, goal, status] = last.split('/');
          if (
            (t.operation === 'failed' && op !== 'failed') ||
            (t.status.type === 'systemError' && status !== 'systemError')
          ) {
            if (!following) this.event('error', t);
          } else if (
            (t.goal === 'paused' && goal !== 'paused') ||
            (t.operation === 'interrupted' && op !== 'interrupted')
          ) {
            if (
              this.ctx.prefs.events.includes('paused') &&
              !(await this.offerResume(t, link, user.current)) &&
              !following
            )
              this.event('paused', t);
          } else if (
            t.operation === 'completed' &&
            !t.waiting &&
            (op !== 'completed' || last.split('/')[0] !== t.turnId) &&
            !following
          )
            this.event('done', t);
        }
        await this.requests(t, user.current);
      }
    }
    if (user && link && user.current()) await this.sessions.tick(link, user.current, user.user);
    if (user && link && user.current() && this.ctx.prefs.status && this.ctx.prefs.details)
      await this.reports.tick(
        [...link.index.tasks.values()],
        this.words,
        this.ctx.save,
        async (text) => {
          if (user.current()) await this.send(this.navigation({ text, entities: [] }));
        },
      );
    if (!this.backlog.length) return;
    if (this.ctx.prefs.group && !this.nextFlush) {
      this.nextFlush = Date.now() + 2500;
      return;
    }
    if (Date.now() < this.nextFlush) return;
    this.nextFlush = 0;
    const batch = this.backlog.slice(0, this.ctx.prefs.group ? 10 : 1);
    await this.send(this.navigation(summary(batch)));
    this.backlog.splice(0, batch.length);
  }
  private accountMessage?: { id: number; digest: string };
  private async accounts(page: number, parent?: number) {
    if (!this.ctx.prefs.status || !this.ctx.prefs.details)
      return this.send(styled(this.words.accountsOff));
    const rows = await CodexAccountStore.listAccounts().catch(() => undefined);
    if (!this.ctx.current()) return;
    if (!rows) return this.send(styled(this.words.accountsError));
    const content = accountPage(rows, page, this.words);
    const digest = fingerprint(content);
    // Only edit our own most recent account list. Old buttons can open a
    // new list after a restart but can never overwrite an approval or a result.
    if (parent && this.accountMessage?.id === parent) {
      if (digest === this.accountMessage.digest) return;
      try {
        await this.ctx.api.editMessage(this.ctx.owner, parent, content);
        this.accountMessage = { id: parent, digest };
        return;
      } catch (error) {
        if (!(error instanceof TelegramFault) || error.kind !== 'rejected') throw error;
      }
    }
    this.accountMessage = { id: await this.send(content), digest };
  }
  private navigation(message: Message): Message {
    const w = this.words;
    return {
      ...message,
      buttons: [
        ...(this.ctx.prefs.status && this.ctx.prefs.details
          ? [
              { text: w.projects, callback_data: 'qw:projeler' },
              { text: w.sessions, callback_data: 'qw:oturumlar' },
            ]
          : []),
        { text: w.menu, callback_data: 'qw:menu' },
      ],
    };
  }
  private async status() {
    if (!this.ctx.prefs.status || Date.now() - this.lastStatus < 5000) return;
    this.lastStatus = Date.now();
    const link = sharedDesktop.connection();
    const scope = link && (await this.verified(link));
    if (!link || !scope) return this.send(notification('disconnected', this.words));
    const lines: Message[] = [];
    for (const t of link.index.tasks.values()) {
      if (!scope.current()) continue;
      lines.push(join(' · ', styled(sessionState(t, this.words)), this.label(t)));
      if (lines.length === 10) {
        if (!scope.current()) return;
        await this.send(this.navigation(summary(lines, this.words.status)));
        lines.length = 0;
      }
    }
    if (scope.current() && (lines.length || !link.index.tasks.size))
      await this.send(
        this.navigation(
          lines.length ? summary(lines, this.words.status) : notification('empty', this.words),
        ),
      );
    for (const t of link.index.tasks.values()) {
      if (!scope.current()) return;
      if (t.waiting) await this.requests(t, scope.current, true);
      else await this.offerResume(t, link, scope.current);
    }
  }
  private launchOffer?: { key: string; message: number; expires: number; account: string };
  private canLaunch() {
    const c = this.ctx;
    return (
      c.current() &&
      c.prefs.status &&
      c.prefs.details &&
      getQuitIntent() === 'none' &&
      sharedDesktop.summary().state === 'ready' &&
      sharedDesktop.automation?.allowsDesktopLaunch()
    );
  }
  private async offerDesktop() {
    const w = this.words;
    this.launchOffer = undefined;
    if (sharedDesktop.automationStatus?.().state === 'waitingQuota') {
      await this.send(styled(w.parked));
      return;
    }
    if (this.canLaunch()) {
      const active = await CodexAccountStore.getActiveAccount();
      if (active && !(await readPendingCodexActivation()) && this.canLaunch()) {
        const key = 'ql.' + randomBytes(16).toString('hex');
        const message = await this.send({
          ...styled(w.desktopClosed),
          buttons: [
            { text: w.openDesktop, callback_data: key },
            { text: w.menu, callback_data: 'qw:menu' },
          ],
        });
        this.launchOffer = {
          key,
          message,
          expires: Date.now() + 60000,
          account: preferenceKey(active),
        };
        return;
      }
    }
    await this.send(styled(w.disconnected));
  }
  private async launchDesktop(callback: NonNullable<Update['callback_query']>) {
    const offer = this.launchOffer,
      w = this.words,
      target = callback.message;
    if (
      !offer ||
      !target?.from?.is_bot ||
      target.from.id !== this.ctx.bot ||
      target.message_id !== offer.message ||
      callback.data !== offer.key ||
      Date.now() >= offer.expires
    ) {
      await this.send(styled(w.stale));
      return;
    }
    this.launchOffer = undefined;
    const options = { acquireTimeoutMs: 3000 };
    const launched = await runWithCodexAuthOperationLock(
      () =>
        runWithCodexSwitchLock(async () => {
          const active = await CodexAccountStore.getActiveAccount();
          if (
            !active ||
            preferenceKey(active) !== offer.account ||
            (await readPendingCodexActivation()) ||
            Date.now() >= offer.expires ||
            !this.canLaunch()
          )
            return false;
          const result = await sharedDesktop.launch();
          return result.state === 'starting' || result.state === 'connected';
        }, options),
      options,
    ).catch(() => false);
    if (this.ctx.current())
      await this.send({
        ...styled(
          launched
            ? w.desktopOpening
            : sharedDesktop.automationStatus?.().state === 'waitingQuota'
              ? w.parked
              : w.disconnected,
        ),
        buttons: [
          { text: w.projects, callback_data: 'qw:projeler' },
          { text: w.menu, callback_data: 'qw:menu' },
        ],
      });
  }
  async handle(u: Update) {
    const c = this.ctx;
    if (!c.current() || privateSender(u) !== c.owner || this.processing) return;
    const action = menuAction(u, c.bot);
    const callback = u.callback_query;
    const target = callback?.message ?? u.message?.reply_to_message;
    const card = target && this.cards.get(target.message_id);
    const refresh =
      callback?.data === 'status' && callback.message?.from?.id === c.bot && c.prefs.status;
    const value = card?.interactive && answer(card, u, c.bot);
    if (callback)
      void c.api
        .call('answerCallbackQuery', {
          callback_query_id: callback.id,
          ...(!action &&
            !refresh &&
            !callback.data?.startsWith('ot.') &&
            !callback.data?.startsWith('qp.') &&
            !callback.data?.startsWith('ql.') &&
            (!value || !card || !stillCurrent(card.offer, Date.now())) && {
              text: this.words.closed,
            }),
        })
        .catch(() => {});
    if (action?.type === 'menu') {
      await this.send(menu(this.words));
      return;
    }
    if (action?.type === 'hesaplar') {
      await this.accounts(action.page, callback?.message?.message_id);
      return;
    }
    if (refresh || action?.type === 'status') {
      if (c.prefs.status) await this.status();
      else await this.send(styled(this.words.statusOff));
      return;
    }
    const command =
      action?.type === 'panel' || action?.type === 'projeler' || action?.type === 'rapor'
        ? action.type
        : undefined;
    const launch = callback?.data?.startsWith('ql.');
    if (command || launch || this.panel.matches(u)) {
      if (!c.prefs.status || !c.prefs.details) {
        await this.send(styled(this.words.sessionsOff));
        return;
      }
      this.processing = true;
      try {
        if (launch && callback) return await this.launchDesktop(callback);
        const link = sharedDesktop.connection(),
          scope = link && (await this.verified(link));
        if (!link && command === 'projeler') return await this.offerDesktop();
        if (!link || !scope?.current()) {
          if (c.current()) await this.send(styled(this.words.disconnected));
          return;
        }
        await this.panel.handle(u, link, scope.user, scope.current, command);
      } finally {
        this.processing = false;
      }
      return;
    }
    if (action?.type === 'oturumlar' || this.sessions.matches(u)) {
      this.processing = true;
      try {
        await this.sessions.handle(u, action?.type === 'oturumlar');
      } finally {
        this.processing = false;
      }
      return;
    }
    if (!card || !value) {
      if (
        !card &&
        u.message &&
        !target &&
        Math.abs(Date.now() - u.message.date * 1000) < 60000 &&
        !u.message.text?.startsWith('/')
      ) {
        await this.send(menu(this.words));
        return;
      }
      if (
        !card &&
        u.message?.text &&
        target?.from?.id === c.bot &&
        target.chat.id === c.owner &&
        Math.abs(Date.now() - u.message.date * 1000) < 60000
      )
        await this.send(notification('closed', this.words), u.message.message_id);
      return;
    }
    this.processing = true;
    this.cards.delete(card.message);
    const o = card.offer;
    let outcome: Result = 'closed';
    try {
      const link = sharedDesktop.connection();
      if (link?.index.tasks.get(o.task.threadId) !== o.task || !pending(o, Date.now())) return;
      if (Date.now() >= o.expires) {
        outcome = 'expired';
        return;
      }
      const answers = [...card.answers, value];
      const more =
        o.prompt && 'questions' in o.prompt && answers.length < o.prompt.questions.length;
      const verified = await this.withTask(
        o.task,
        async (rpc, valid) =>
          stillCurrent(o, Date.now()) && (more || deliver(rpc, o, answers, valid)),
      );
      if (verified) {
        if (more) {
          await this.present(o, answers);
          outcome = 'next';
        } else if (o.goal) outcome = 'resumed';
        else if (o.prompt && 'decisions' in o.prompt) {
          outcome =
            value === 'accept'
              ? o.prompt.kind === 'permission'
                ? 'granted'
                : 'accepted'
              : value === 'decline'
                ? 'declined'
                : 'cancelled';
        } else outcome = 'resolved';
      } else outcome = 'check';
    } catch {
      outcome = 'check';
    } finally {
      try {
        await this.retire(
          card.message,
          c.current()
            ? this.result(card, outcome, callback ? value : undefined)
            : notification('closed', this.words),
          card.replyOnly,
        );
      } finally {
        this.processing = false;
      }
    }
  }
}
