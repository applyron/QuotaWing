import { randomBytes } from 'node:crypto';
import os from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { MANAGER_KEYCHAIN_SERVICE_NAME as service } from '../config/managerBrand';
import { loadKeyringStore } from '../utils/keyringStore';
import { getLocalCodexSetting, setLocalCodexSetting } from '../codex/codexAdapter/localSettings';
import { fingerprint } from '../codex/desktop/recovery';
import { ConfigManager } from '../ipc/config/manager';
import {
  initialTelegram,
  telegramPrefs,
  type TelegramPrefs,
  type TelegramView,
  type TelegramAction,
} from '../types/telegram';
import { BotApi, botToken, privateSender, TelegramFault, update } from './api';
import { installMenu, menu } from './menu';
import { notification } from './messages';
import { tracking } from './reports';
import { Board } from './board';
import { followSchema } from './sessions';
import type { RecoveredTurn } from '../codex/desktop/service';
import { tr, en } from './text';

const record = z.object({
  bot: z.string(),
  botId: z.int(),
  owner: z.int(),
  enabled: z.boolean(),
  prefs: z.object(telegramPrefs.shape),
  offset: z.int(),
  tracking: tracking.default(() => tracking.parse({})),
  follows: z.array(followSchema).default([]),
  receipts: z.array(z.object({ key: z.string(), message: z.int(), at: z.number() })),
});
const empty = () => ({
  bot: '',
  botId: 0,
  owner: 0,
  enabled: false,
  prefs: initialTelegram,
  offset: 0,
  tracking: tracking.parse({}),
  follows: [],
  receipts: [],
});
const account = () => 'TelegramBot-' + fingerprint(os.homedir()).slice(0, 24);
const name = 'telegram.local';
const words = () => (ConfigManager.getCachedConfig()?.language === 'en' ? en : tr);
type State = TelegramView['state'];
const secret = z.object({ token: z.string().regex(botToken), owner: z.int() });
export function pairingMatch(code: string, start: number, now: number, raw: unknown) {
  const u = update.safeParse(raw).data;
  if (
    !u?.message ||
    now < start ||
    now >= start + 180000 ||
    u.message.date * 1000 < start - 1000 ||
    u.message.reply_to_message
  )
    return;
  if (u.message.text !== code && u.message.text !== '/start ' + code) return;
  return privateSender(u);
}
export function deliveryPreferences(prefs: TelegramPrefs, privateMode: boolean): TelegramPrefs {
  return privateMode ? { ...prefs, details: false, status: false, resume: false } : prefs;
}
class Telegram {
  private data: z.infer<typeof record> = empty();
  private state: State = 'off';
  private api?: BotApi;
  private board?: Board;
  private pairing?: { code: string; start: number };
  private busy = false;
  private initialized = false;
  private timer?: NodeJS.Timeout;
  private menuRetry?: NodeJS.Timeout;
  private expiry?: NodeJS.Timeout;
  private reconnect?: NodeJS.Timeout;
  private retrySeconds = 2;
  private closing = false;
  private read() {
    if (this.initialized) return;
    this.data = record.parse(getLocalCodexSetting(name, null, { strict: true }) ?? empty());
    this.initialized = true;
  }
  private save() {
    try {
      setLocalCodexSetting(name, this.data.bot ? this.data : null, { strict: true });
    } catch {
      this.cancel();
      this.state = 'storage';
      throw Error('storage');
    }
  }
  private cancel() {
    clearTimeout(this.timer);
    clearTimeout(this.menuRetry);
    clearTimeout(this.reconnect);
    clearTimeout(this.expiry);
    this.api?.stop();
    this.api = undefined;
    this.board = undefined;
    this.pairing = undefined;
  }
  stop() {
    this.closing = true;
    this.cancel();
  }
  private async disable() {
    const prior = this.api;
    const d = this.data;
    this.cancel();
    d.enabled = false;
    d.follows.length = 0;
    this.save();
    this.state = 'off';
    if (prior && d.owner && d.receipts.some((r) => r.message)) {
      const api = await this.savedApi();
      try {
        await this.createBoard(api).clean();
      } finally {
        api.stop();
      }
    }
  }
  private async savedApi() {
    const store = await loadKeyringStore();
    const entry = secret.parse(JSON.parse((await store.getPassword(service, account())) ?? 'null'));
    if (entry.owner !== this.data.owner) throw Error('vault');
    return new BotApi(entry.token);
  }
  recovered(change: RecoveredTurn) {
    this.read();
    const d = this.data;
    if (!d.enabled || !d.prefs.status || !d.prefs.details) return;
    const watch = d.follows.find(
      (w) =>
        w.account === change.source &&
        w.thread === change.thread &&
        w.turn === change.turn &&
        w.project === change.project &&
        !w.sent,
    );
    if (!watch) return;
    watch.account = change.target;
    watch.turn = change.next;
    delete watch.digest;
    this.save();
  }
  private privateMode = false;
  privacy(enabled: boolean) {
    if (enabled === this.privateMode) return;
    this.privateMode = enabled;
    if (this.api && this.data.owner) {
      this.board = this.createBoard(this.api);
      void this.board.clean().catch(() => {});
    }
  }
  private createBoard(api: BotApi) {
    const masked = this.privateMode;
    const d = this.data;
    const prefs = d.prefs;
    const board: Board = new Board({
      api,
      owner: d.owner,
      bot: d.botId,
      current: () =>
        this.api === api && this.board === board && d.enabled && prefs === d.prefs && !this.closing,
      prefs: deliveryPreferences(prefs, masked),
      tracking: d.tracking,
      receipts: d.receipts,
      follows: d.follows,
      save: () => {
        if (this.data === d) this.save();
      },
      failed: () => {
        if (this.board === board) this.state = 'network';
      },
      text: words,
    });
    return board;
  }
  // Register only in the paired chat. A Telegram menu outage must never
  // delay polling, pending decisions, or the delivery of final answers.
  private registerMenu(api: BotApi, retrySeconds = 5) {
    if (this.api !== api || !this.data.owner || !this.data.enabled) return;
    void installMenu(api, this.data.owner, words()).catch((error) => {
      if (this.api !== api || !(error instanceof TelegramFault) || error.kind !== 'network') return;
      this.menuRetry = setTimeout(
        () => this.registerMenu(api, Math.min(300, retrySeconds * 2)),
        1000 * Math.max(retrySeconds, error.retry),
      );
    });
  }
  private async activate(api: BotApi) {
    this.api = api;
    if (!this.data.owner) {
      this.pairing = { code: randomBytes(6).toString('hex').toUpperCase(), start: Date.now() };
      this.state = 'pairing';
      this.expiry = setTimeout(() => {
        if (this.api === api && this.pairing) {
          this.cancel();
          this.state = 'expired';
        }
      }, 180000);
    } else {
      this.state = 'connected';
      this.board = this.createBoard(api);
      this.registerMenu(api);
      await this.board.clean();
      this.scan(api);
    }
    void this.listen(api).catch(() => {
      if (this.api === api) {
        this.cancel();
        this.state = 'storage';
      }
    });
  }
  private scan(api: BotApi) {
    if (this.api !== api || !this.board) return;
    this.timer = setTimeout(() => {
      void this.board
        ?.tick()
        .catch(() => {
          if (this.api === api) this.state = 'network';
        })
        .finally(() => this.scan(api));
    }, 1200);
  }
  private async listen(api: BotApi) {
    let backoff = 1;
    while (this.api === api) {
      try {
        const d = this.data;
        const batch = await api.poll(d.offset);
        if (this.api !== api) return;
        backoff = 1;
        if (this.state === 'network') this.state = this.pairing ? 'pairing' : 'connected';
        for (const raw of batch) {
          if (this.api !== api) return;
          if (raw.update_id < d.offset) continue;
          d.offset = raw.update_id + 1;
          this.save();
          const u = update.safeParse(raw).data;
          if (!u) continue;
          const pair = this.pairing;
          if (pair) {
            const owner = pairingMatch(pair.code, pair.start, Date.now(), u);
            if (!owner) continue;
            this.pairing = undefined;
            clearTimeout(this.expiry);
            try {
              const vault = await loadKeyringStore();
              const item = secret.parse(
                JSON.parse((await vault.getPassword(service, account())) ?? 'null'),
              );
              if (this.api !== api || item.owner !== 0) return;
              await vault.setPassword(service, account(), JSON.stringify({ ...item, owner }));
              if (this.api !== api) return;
              d.owner = owner;
              d.enabled = true;
              this.save();
            } catch {
              this.cancel();
              this.state = 'vault';
              return;
            }
            this.state = 'connected';
            this.board = this.createBoard(api);
            this.scan(api);
            this.registerMenu(api);
            await api.send(
              owner,
              { ...notification('paired', words()), buttons: menu(words()).buttons },
              true,
            );
          } else await this.board?.handle(u);
        }
      } catch (e) {
        if (this.api !== api) return;
        if (e instanceof TelegramFault && ['invalid', 'conflict', 'webhook'].includes(e.kind)) {
          this.state = e.kind === 'rejected' ? 'network' : e.kind;
          this.cancel();
          this.data.enabled = false;
          this.save();
          return;
        }
        this.state = 'network';
        await delay(1000 * Math.max(backoff, e instanceof TelegramFault ? e.retry : 0), undefined, {
          ref: false,
        });
        backoff = Math.min(60, backoff * 2);
      }
    }
  }
  private async connect() {
    const api = await this.savedApi();
    const bot = await api.validate();
    if (bot.id !== this.data.botId) throw new TelegramFault('invalid');
    this.data.enabled = !!this.data.owner;
    this.save();
    this.retrySeconds = 2;
    if (!this.closing) await this.activate(api);
  }
  async start() {
    try {
      this.read();
      if (this.data.enabled && this.data.owner) await this.control({ type: 'connect' });
    } catch {
      this.state = 'storage';
    }
  }
  private view(): TelegramView {
    const d = this.data;
    return {
      state: this.busy ? 'busy' : this.state,
      bot: d.bot,
      paired: !!d.owner,
      configured: !!d.bot,
      enabled: !!this.api,
      code: this.pairing?.code,
      expires: this.pairing ? this.pairing.start + 180000 : undefined,
      prefs: d.prefs,
    };
  }
  async control(action: TelegramAction): Promise<TelegramView> {
    try {
      this.read();
    } catch {
      this.state = 'storage';
      return this.view();
    }
    if (this.busy || this.closing || action.type === 'read') return this.view();
    this.busy = true;
    try {
      const d = this.data;
      if (action.type === 'pair') {
        const token = action.token.trim();
        if (!botToken.test(token)) throw new TelegramFault('invalid');
        const api = new BotApi(token);
        const bot = await api.validate();
        await this.disable();
        const store = await loadKeyringStore();
        const value = JSON.stringify({ token, owner: 0 });
        await store.setPassword(service, account(), value);
        if ((await store.getPassword(service, account())) !== value) throw Error('vault');
        this.data = { ...empty(), bot: bot.username, botId: bot.id };
        this.save();
        await this.activate(api);
      } else if (action.type === 'delete') {
        await this.disable();
        const store = await loadKeyringStore();
        await store.deletePassword(service, account());
        if (await store.getPassword(service, account())) throw Error('vault');
        this.data = empty();
        this.save();
      } else if (action.type === 'disconnect') {
        await this.disable();
      } else if (action.type === 'test' && this.api && d.owner) {
        await this.api.send(d.owner, notification('test', words()), d.prefs.quiet);
        this.state = 'tested';
      } else if (action.type === 'connect' && d.bot && !this.api) await this.connect();
      else if (action.type === 'prefs' && d.owner) {
        // Keep the single long poll alive. Replacing preferences invalidates all
        // outstanding actions, including any waiting on an account lock.
        d.prefs = action.prefs;
        if (!d.prefs.status || !d.prefs.details) {
          d.follows.length = 0;
          d.tracking = tracking.parse({});
        }
        this.save();
        if (this.api) {
          this.board = this.createBoard(this.api);
          await this.board.clean();
        }
      }
    } catch (e) {
      if (this.state !== 'storage')
        this.state =
          e instanceof TelegramFault ? (e.kind === 'rejected' ? 'network' : e.kind) : 'vault';
      if (
        action.type === 'connect' &&
        this.data.enabled &&
        !this.api &&
        !this.closing &&
        this.state === 'network'
      ) {
        clearTimeout(this.reconnect);
        this.reconnect = setTimeout(
          () => {
            if (this.data.enabled && !this.closing && !this.api)
              void this.control({ type: 'connect' });
          },
          1000 * Math.max(this.retrySeconds, e instanceof TelegramFault ? e.retry : 0),
        );
        this.retrySeconds = Math.min(60, this.retrySeconds * 2);
      }
    } finally {
      this.busy = false;
    }
    return this.view();
  }
}
export const telegram = new Telegram();
