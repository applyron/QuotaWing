import { describe, expect, it, vi } from 'vitest';
import { BotApi, TelegramFault, privateSender, type Update } from '../../telegram/api';
import { pairingMatch, deliveryPreferences, telegram } from '../../telegram/service';
import { Board, type Receipt } from '../../telegram/board';
import { answer, deliver, offers, stillCurrent } from '../../telegram/actions';
import { tr, en } from '../../telegram/text';
import { join, styled, messageParts, keyboard } from '../../telegram/format';
import {
  cardMessage,
  summary,
  notification,
  outcomeMessage,
  type Result,
} from '../../telegram/messages';
import { DesktopTask } from '../../codex/desktop/tasks';
import { decisionBody, questions } from '../../codex/desktop/prompts';
import { fingerprint } from '../../codex/desktop/recovery';
import { finalParts, finalMessage } from '../../telegram/final';
import { finalText, type Follow } from '../../telegram/sessions';
import { accountPage } from '../../telegram/accounts';
import type { CodexAccountRecord } from '../../codex/types';
import { initialTelegram } from '../../types/telegram';

const state = vi.hoisted(() => ({
  canLaunch: false,
  launch: vi.fn(async () => ({ state: 'starting' })),
  parked: [] as string[],
  accounts: vi.fn<() => Promise<CodexAccountRecord[]>>(),
  held: [] as { thread: string; project: string; turn: string; decision: 'question' }[],
  notices: [] as { key: string; decision: string }[],
  link: undefined as unknown,
  active: true,
  account: 'a',
}));
vi.mock('../../codex/desktop/service', () => ({
  sharedDesktop: {
    summary: () => ({ state: state.canLaunch ? 'ready' : 'disabled' }),
    launch: state.launch,
    connection: () => state.link,
    automationStatus: () => ({ state: state.parked.length ? 'waitingQuota' : 'ready' }),
    automation: {
      allowsDesktopLaunch: () => !state.parked.length,
      parkedSessions: () => state.parked,
      decisionNotices: () => state.notices,
      heldSessions: () => state.held,
    },
  },
}));
vi.mock('../../codex/desktop/managed', () => ({
  managedInstance: () => ({ identity: () => state.active }),
}));
vi.mock('../../codex/desktop/publishQuota', () => ({ matchesDesktopAccount: () => state.active }));
vi.mock('../../codex/codexAdapter/pendingActivation', () => ({
  readPendingCodexActivation: async () => null,
}));
vi.mock('../../codex/codexAccountStore', () => ({
  CodexAccountStore: {
    listAccounts: state.accounts,
    getActiveAccount: async () => ({ id: state.account, accountId: 'w' }),
  },
}));
vi.mock('../../codex/codexAdapter/localSettings', () => ({
  getLocalCodexSetting: () => ({
    bot: 'test',
    botId: 30,
    owner: 20,
    enabled: true,
    offset: 0,
    receipts: [],
    prefs: initialTelegram,
  }),
  setLocalCodexSetting: vi.fn(),
}));
vi.mock('../../utils/keyringStore', () => ({
  loadKeyringStore: async () => ({
    getPassword: async () => JSON.stringify({ token: '12345:' + 'X'.repeat(36), owner: 20 }),
  }),
}));
vi.mock('../../ipc/config/manager', () => ({ ConfigManager: { getCachedConfig: () => null } }));

const user = { id: 20, is_bot: false },
  bot = { id: 30, is_bot: true };
const message = {
  from: user,
  chat: { type: 'private', id: 20 },
  date: 1000,
  message_id: 10,
  text: 'ABCD',
};
const update = { update_id: 100, message };
const scope = { instance: '1/2/3', account: 'me', workspace: 'w' };
const setup = (threadId = 'thread', cwd = '/project') => {
  const thread = { id: threadId, cwd, status: { type: 'active' as const } };
  const turn = { id: 't', status: 'inProgress' as const, items: [] };
  const t = new DesktopTask(scope, { ...thread, turns: [turn] });
  const params = { threadId, turnId: 't', itemId: 'i', cwd };
  const prompt = (method: string, extra: object) =>
    t.apply({ method, id: 0, params: { ...params, ...extra } });
  const command = (command = 'printf TEST_OK') =>
    prompt('item/commandExecution/requestApproval', {
      kind: 'command',
      command,
      environmentId: 'local',
      availableDecisions: ['accept', 'acceptForSession', 'cancel'],
    });
  const resolve = () =>
    t.apply({ method: 'serverRequest/resolved', params: { threadId, requestId: 0 } });
  const question = {
    type: 'agentMessage',
    id: 'q',
    questions: [{ title: 'Choose color?', options: ['Blue', 'Green'] }],
  };
  const ask = () => t.apply({ method: 'item/completed', params: { ...params, item: question } });
  return { t, thread, turn, params, prompt, command, resolve, question, ask };
};
describe('Telegram pairing and routing', () => {
  it('only accepts a fresh matching private challenge', () => {
    expect(pairingMatch('ABCD', 1000000, 1000200, update)).toBe(20);
    expect(pairingMatch('ABCD', 1000000, 1180000, update)).toBeUndefined();
    expect(pairingMatch('ABCD', 1100000, 1100000, update)).toBeUndefined();
    expect(pairingMatch('ABCDE', 1000000, 1000200, update)).toBeUndefined();
    for (const overrides of [
      { chat: { type: 'group', id: 20 } },
      { chat: { type: 'private', id: 21 } },
      { from: bot },
      { forward_origin: {} },
    ])
      expect(privateSender({ ...update, message: { ...message, ...overrides } })).toBeUndefined();
  });
  it('checks bot, reply, timestamp, opaque callback and message id', () => {
    const { ask, t } = setup();
    ask();
    const card = { offer: offers(t, 0)[0], message: 7, nonce: 'n', created: 1000000, answers: [] };
    const reply = { ...message, from: bot, message_id: 7 };
    const cb = { id: '1', message: reply, data: 'n.1', from: user };
    expect(answer(card, update, 30)).toBeUndefined();
    expect(answer(card, { ...update, message: { ...message, reply_to_message: reply } }, 30)).toBe(
      'ABCD',
    );
    expect(
      answer(
        card,
        { ...update, message: { ...message, reply_to_message: reply, text: '/start' } },
        30,
      ),
    ).toBeUndefined();
    const button = (overrides: object) =>
      answer(card, { update_id: 101, callback_query: { ...cb, ...overrides } }, 30);
    expect(button({})).toBe('Green');
    for (const overrides of [
      { message: { ...reply, message_id: 6 } },
      { message: { ...reply, from: user } },
      { data: 'old.1' },
      { data: 'n.99' },
    ])
      expect(button(overrides)).toBeUndefined();
  });
  it('does not change an existing webhook or expose token-bearing HTTP errors', async () => {
    const api = new BotApi('secret');
    const request = vi
      .spyOn(api, 'call')
      .mockResolvedValueOnce({ username: 'test', id: 30, is_bot: true })
      .mockResolvedValueOnce({ url: 'existing' });
    await expect(api.validate()).rejects.toMatchObject({ kind: 'webhook' });
    expect(request.mock.calls.map((c) => c[0])).toEqual(['getMe', 'getWebhookInfo']);
    request.mockRestore();
    const web = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(null, { status: 409 }))
      .mockRejectedValueOnce(Error('url/secret'));
    try {
      await expect(api.poll(5)).rejects.toMatchObject({ kind: 'conflict' });
      await expect(api.poll(5)).rejects.toThrow(/^network$/);
    } finally {
      web.mockRestore();
    }
  });
});
describe('Telegram decision boundaries', () => {
  it('keeps the full question and choices regardless of words, punctuation and length', () => {
    for (const title of [
      'Kullanıcı girişini doğrulamak için hangi ortamı kullanalım?',
      'API key alanının adı?',
      'Visit https://example.org',
      'E-posta · name@example.org',
      'Şifre?',
      'A'.repeat(250),
    ]) {
      const options = ['Birinci seçenek: ' + 'b'.repeat(80), 'İkinci seçenek'];
      expect(questions([{ title, options }], false)?.[0]).toMatchObject({
        title,
        choices: options,
      });
    }
    expect(questions([{ title: 'Serbest soru?' }], false)?.[0].free).toBe(true);
    expect(
      questions(
        [{ id: 'x', question: 'Name?', isSecret: true, isOther: true, options: null }],
        true,
      )?.[0].title,
    ).toBe('Name?');
    expect(questions([{ title: '' }], false)).toBeUndefined();
  });
  it('shows full commands and only permits offered one-time decisions', () => {
    for (const cmd of [
      'date; pwd',
      'rm -rf demo',
      'printf $TOKEN',
      "/usr/bin/bash -lc 'pwd; pwd'",
      'pwd\nwhoami',
    ]) {
      const { t, command } = setup();
      command(cmd);
      expect(offers(t, 0)[0].prompt).toMatchObject({
        kind: 'command',
        command: cmd,
        decisions: ['accept', 'cancel'],
      });
    }
    const { t, command } = setup();
    command("/usr/bin/bash -lc 'printf TEST_OK'");
    const p = offers(t, 0)[0].prompt!;
    expect(decisionBody(p, ['accept'])).toEqual({ decision: 'accept' });
    expect(decisionBody(p, ['cancel'])).toEqual({ decision: 'cancel' });
    expect(decisionBody(p, ['decline'])).toBeUndefined();
    expect(decisionBody(p, ['acceptForSession'])).toBeUndefined();
  });
  it('shows file paths and roots without the diff and invalidates edited patches', () => {
    for (const [path, root] of [
      ['demo.txt', null],
      ['../demo.txt', null],
      ['demo.txt', '/tmp'],
      ['.env', null],
    ] as const) {
      const { t, params, prompt } = setup();
      t.apply({
        method: 'item/started',
        params: {
          ...params,
          item: {
            type: 'fileChange',
            id: 'i',
            changes: [{ kind: { type: 'add' }, path, diff: 'SECRET' }],
          },
        },
      });
      prompt('item/fileChange/requestApproval', { grantRoot: root });
      const p = offers(t, 0)[0].prompt;
      expect(p).toMatchObject({ kind: 'file', files: [{ path }], root: root ?? undefined });
      if (p) {
        expect(JSON.stringify(p)).not.toContain('SECRET');
        expect(decisionBody(p, ['decline'])).toEqual({ decision: 'decline' });
        expect(decisionBody(p, ['cancel'])).toEqual({ decision: 'cancel' });
        const old = offers(t, 0)[0];
        t.apply({ method: 'item/fileChange/patchUpdated', params: { ...params, changes: [] } });
        expect(stillCurrent(old, 1)).toBe(false);
        expect(t.waiting).toBe(true);
        expect(offers(t, 1)[0].prompt).toBeUndefined();
        t.apply({ method: 'serverRequest/resolved', params: { ...params, requestId: 0 } });
        expect(t.waiting).toBe(false);
      }
    }
  });
  it('binds permission requests to the turn and never grants unlisted capabilities', () => {
    const { t, prompt } = setup();
    prompt('item/permissions/requestApproval', {
      permissions: { fileSystem: null, network: { enabled: true } },
    });
    const p = offers(t, 0)[0].prompt!;
    expect(decisionBody(p, ['accept'])).toEqual({
      permissions: { network: { enabled: true } },
      scope: 'turn',
    });
    expect(decisionBody(p, ['decline'])).toEqual({ permissions: {}, scope: 'turn' });
    expect(decisionBody(p, ['cancel'])).toBeUndefined();
  });
  it('answers structured multi-question RPC once using its original numeric id', async () => {
    const { t, prompt, resolve } = setup();
    prompt('item/tool/requestUserInput', {
      questions: [
        {
          id: 'color',
          question: 'Which color?',
          isSecret: false,
          isOther: false,
          options: [{ label: 'Blue' }],
        },
        { id: 'other', question: 'Name?', isSecret: false, isOther: true, options: null },
      ],
    });
    const o = offers(t, Date.now())[0],
      rpc = { request: vi.fn(), respond: vi.fn(resolve) };
    expect(await deliver(rpc, o, ['Red', 'x'], () => true)).toBe(false);
    expect(await deliver(rpc, o, ['Blue', 'x'], () => true)).toBe(true);
    expect(await deliver(rpc, o, ['Blue', 'x'], () => true)).toBe(false);
    expect(rpc.respond).toHaveBeenCalledExactlyOnceWith(0, {
      answers: { color: { answers: ['Blue'] }, other: { answers: ['x'] } },
    });
    expect(rpc.request).not.toHaveBeenCalled();
  });
});
describe('Telegram asynchronous questions', () => {
  it.each(['active', 'completed', 'answered', 'different turn', 'different project'])(
    'rechecks %s before mutating',
    async (mode) => {
      const { t, turn, thread, question, ask } = setup();
      ask();
      const active = mode === 'active';
      if (!active) {
        t.operation = 'completed';
        t.status = { type: 'idle' };
      }
      const o = offers(t, Date.now())[0];
      const rpc = {
        respond: vi.fn(),
        request: vi.fn(async (method: string) => {
          if (method === 'thread/read')
            return {
              thread: {
                ...thread,
                status: t.status,
                cwd: mode === 'different project' ? '/other' : thread.cwd,
              },
            };
          if (method === 'thread/turns/list')
            return {
              data: [
                {
                  ...turn,
                  id: mode === 'different turn' ? 'next' : 't',
                  status: t.operation,
                  items:
                    mode === 'answered'
                      ? [question, { type: 'userMessage', id: 'reply' }]
                      : [question],
                },
              ],
            };
          if (method === 'thread/goal/get') return { goal: null };
          return active ? { turnId: 't' } : { turn: { id: 'next' } };
        }),
      };
      expect(await deliver(rpc, o, ['Blue'], () => true)).toBe(
        ['active', 'completed'].includes(mode),
      );
      const writes = rpc.request.mock.calls.map((c) => c[0]).filter((m) => m.startsWith('turn/'));
      expect(writes).toEqual(active ? ['turn/steer'] : mode === 'completed' ? ['turn/start'] : []);
      if (active)
        expect(rpc.request).toHaveBeenCalledWith(
          'turn/steer',
          expect.objectContaining({ expectedTurnId: 't' }),
        );
    },
  );
  it('requires explicit selection of the same paused goal', async () => {
    const { t, thread, turn } = setup();
    t.goal = 'paused';
    t.status = { type: 'idle' };
    t.operation = 'interrupted';
    const goal = { status: 'paused', createdAt: 10, objective: 'Private' };
    const rpc = {
      respond: vi.fn(),
      request: vi.fn(async (m: string) => {
        if (m === 'thread/read') return { thread: { ...thread, status: t.status } };
        if (m === 'thread/turns/list') return { data: [{ ...turn, status: 'interrupted' }] };
        return { goal: m === 'thread/goal/set' ? { ...goal, status: 'active' } : goal };
      }),
    };
    const o = {
      key: 'k',
      turn: 't',
      goal: fingerprint(10, 'Private'),
      task: t,
      expires: Date.now() + 3000,
    };
    expect(await deliver(rpc, { ...o, goal: 'other' }, ['resume'], () => true)).toBe(false);
    expect(await deliver(rpc, o, ['resume'], () => true)).toBe(true);
    expect(rpc.request).toHaveBeenCalledWith('thread/goal/set', {
      threadId: 'thread',
      status: 'active',
      origin: 'user',
    });
    expect(stillCurrent(o, o.expires)).toBe(false);
  });
});
describe('Telegram delivery', () => {
  function delivery(...tasks: DesktopTask[]) {
    state.active = true;
    state.link = { rpc: {}, index: { scope, tasks: new Map(tasks.map((t) => [t.threadId, t])) } };
    const api = new BotApi('unused');
    const send = vi.spyOn(api, 'send').mockResolvedValue(15);
    const ctx = {
      api,
      bot: 30,
      owner: 20,
      prefs: { ...initialTelegram, details: true },
      current: () => true,
      save: vi.fn(),
      text: () => tr,
      receipts: [] as Receipt[],
      failed: vi.fn(),
    };
    return { board: new Board(ctx), ctx, send };
  }
  it('reconnects a paired bot after transient startup failure and stops on disconnect', async () => {
    vi.useFakeTimers();
    const validate = vi
      .spyOn(BotApi.prototype, 'validate')
      .mockRejectedValueOnce(new TelegramFault('network', 4))
      .mockResolvedValue({ username: 'test', id: 30, is_bot: true });
    const register = vi
      .spyOn(BotApi.prototype, 'call')
      .mockRejectedValueOnce(new TelegramFault('network', 8))
      .mockResolvedValue(true);
    const poll = vi.spyOn(BotApi.prototype, 'poll').mockReturnValue(new Promise(() => {}));
    try {
      await telegram.start();
      expect(await telegram.control({ type: 'read' })).toMatchObject({
        state: 'network',
        enabled: false,
      });
      await vi.advanceTimersByTimeAsync(3999);
      expect(validate).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(1);
      expect(await telegram.control({ type: 'read' })).toMatchObject({
        state: 'connected',
        enabled: true,
      });
      expect(poll).toHaveBeenCalledOnce();
      expect(register).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(7999);
      expect(register).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(1);
      expect(register.mock.calls.map(([method]) => method)).toEqual([
        'setMyCommands',
        'setMyCommands',
        'setChatMenuButton',
      ]);
      expect(register.mock.calls[1][1]).toEqual({
        scope: { type: 'chat', chat_id: 20 },
        commands: [
          { command: 'panel', description: tr.panel },
          { command: 'status', description: tr.status },
          { command: 'projeler', description: tr.projects },
          { command: 'oturumlar', description: tr.sessions },
          { command: 'rapor', description: tr.reports },
          { command: 'hesaplar', description: tr.accounts },
          { command: 'menu', description: tr.menu },
        ],
      });
      expect(register.mock.calls[2][1]).toEqual({ chat_id: 20, menu_button: { type: 'commands' } });
      await telegram.control({ type: 'disconnect' });
      await vi.advanceTimersByTimeAsync(60000);
      expect(validate).toHaveBeenCalledTimes(2);
    } finally {
      telegram.stop();
      register.mockRestore();
      poll.mockRestore();
      validate.mockRestore();
      vi.useRealTimers();
    }
  });
  const account = (n: number, now = Date.now()): CodexAccountRecord => ({
    id: 'secret-row-' + n,
    accountId: 'secret-account-' + n,
    isActive: n === 1,
    sortOrder: n,
    email: 'user' + n + '@example.org',
    label: null,
    authMode: 'chatgpt',
    workspace: null,
    createdAt: now,
    updatedAt: now,
    lastRefreshedAt: now,
    snapshot: {
      session: {
        state: 'ready',
        accountType: 'chatgpt',
        authMode: 'chatgpt',
        email: null,
        planType: 'plus',
        requiresOpenaiAuth: true,
        serviceTier: null,
        agentMode: null,
        lastUpdatedAt: now,
      },
      quota: {
        planType: 'plus',
        limitId: null,
        limitName: null,
        credits: null,
        primary: { usedPercent: 30.5, windowDurationMins: 10080, resetsAt: now + 60000 },
        secondary: { usedPercent: 100, windowDurationMins: 300, resetsAt: now + 60000 },
      },
      lastUpdatedAt: now,
      quotaByLimitId: null,
    },
  });
  const query = (text: string): Update => ({
    update_id: 123,
    message: { ...message, text, date: Math.floor(Date.now() / 1000) },
  });
  function tap(data: string, sender = bot): Update {
    return {
      update_id: 456,
      callback_query: {
        id: 'clicked',
        data,
        from: user,
        message: { ...message, message_id: 15, from: sender },
      },
    };
  }
  it('offers a single desktop launch only from the owner’s project card', async () => {
    const { board, ctx, send } = delivery();
    ctx.prefs.status = true;
    state.link = undefined;
    state.canLaunch = true;
    state.launch.mockClear();
    vi.spyOn(ctx.api, 'call').mockResolvedValue(true);
    try {
      await board.handle(query('/projeler'));
      const key = send.mock.calls[0][1].buttons![0].callback_data;
      expect(key).toMatch(/^ql\./);
      expect(state.launch).not.toHaveBeenCalled();
      await board.handle(tap(key, { ...bot, id: 100 }));
      const other = tap(key);
      other.callback_query!.from = { ...user, id: 99 };
      await board.handle(other);
      expect(state.launch).not.toHaveBeenCalled();
      await board.handle(tap(key));
      expect(send.mock.calls.at(-1)![1].text).toBe(tr.desktopOpening);
      await board.handle(tap(key));
      expect(state.launch).toHaveBeenCalledOnce();
    } finally {
      state.canLaunch = false;
    }
  });
  it.each(['quota', 'privacy', 'expired', 'account'])(
    'rechecks %s before a remote desktop launch',
    async (reason) => {
      const { board, ctx, send } = delivery();
      ctx.prefs.status = true;
      state.link = undefined;
      state.canLaunch = true;
      state.launch.mockClear();
      vi.spyOn(ctx.api, 'call').mockResolvedValue(true);
      const old = state.account;
      try {
        await board.handle(query('/projeler'));
        const key = send.mock.calls[0][1].buttons![0].callback_data;
        if (reason === 'quota') state.parked = ['saved'];
        if (reason === 'privacy') ctx.prefs.details = false;
        if (reason === 'expired') {
          vi.useFakeTimers();
          vi.setSystemTime(Date.now() + 61000);
        }
        if (reason === 'account') state.account = 'different';
        await board.handle(tap(key));
        expect(state.launch).not.toHaveBeenCalled();
        if (reason === 'quota') expect(send.mock.calls.at(-1)![1].text).toBe(tr.parked);
      } finally {
        state.parked = [];
        state.canLaunch = false;
        state.account = old;
        vi.useRealTimers();
      }
    },
  );
  it('lists every saved account in pages without Codex and uses duration rather than window order', async () => {
    const { board, ctx, send } = delivery();
    state.link = undefined;
    ctx.prefs.status = true;
    vi.spyOn(ctx.api, 'call').mockResolvedValue(true);
    const edit = vi.spyOn(ctx.api, 'editMessage').mockResolvedValue();
    state.accounts.mockReset().mockResolvedValue(Array.from({ length: 12 }, (_, i) => account(i)));
    await board.handle(query('/hesaplar'));
    const first = send.mock.calls[0][1];
    expect(first.text).toContain('12  (1/2)');
    expect(first.text).toContain(
      '🟢 1. user1@example.org\nPlus · Etkin hesap\n5 saat %0  ·  Haftalık %69,5',
    );
    expect(first.text).not.toMatch(/secret|user10@/);
    await board.handle(tap(first.buttons!.find((b) => b.text === tr.nextPage)!.callback_data));
    const last = edit.mock.calls[0][2];
    expect(last.text).toContain('11. user10@example.org');
    expect(last.text).toContain('12. user11@example.org');
    expect(last.text).not.toContain('user1@');
    const reload = tap(last.buttons!.find((b) => b.text === tr.reload)!.callback_data);
    await board.handle(reload);
    expect(edit).toHaveBeenCalledTimes(1);
    state.accounts.mockResolvedValue([]);
    await board.handle(reload);
    expect(edit.mock.calls[1][2].text).toContain(tr.noAccounts);
    expect(send).toHaveBeenCalledOnce();
  });
  it('distinguishes single-window plans, old data, login required and missing measurements', () => {
    const now = Date.now();
    const single = account(0, now),
      old = account(2, now - 601000),
      login = account(3, now),
      missing = account(4, now);
    single.snapshot!.quota!.secondary = null;
    single.snapshot!.session.planType = null;
    single.snapshot!.quota!.planType = 'free';
    old.label = 'Work\nTeam';
    login.snapshot!.session.state = 'requires_login';
    missing.snapshot = null;
    missing.email = null;
    expect(accountPage([single], 0, en, now).text).toContain(
      'Free\n5 hours No data  ·  Weekly 69.5%',
    );
    const text = accountPage([old, login, missing], 0, tr, now).text;
    expect(text).toContain('Work Team · user2@example.org');
    expect(text).toContain('5 saat Güncel değil  ·  Haftalık Güncel değil');
    expect(text).toContain(tr.loginRequired);
    expect(text).toContain('5 saat Veri yok  ·  Haftalık Veri yok');
    expect(text).not.toMatch(/secret|%/);
  });
  it('fits a page even with long labels and non-BMP characters', () => {
    const page = accountPage(
      Array.from({ length: 10 }, (_, i) => ({
        ...account(i),
        label: '🚀'.repeat(200),
        email: '🚀'.repeat(500),
      })),
      0,
      tr,
    );
    expect(messageParts(page)).toHaveLength(1);
    expect(page.text).not.toContain('�');
  });
  it('routes every menu button in the paired chat and keeps the menu available without a desktop', async () => {
    const { board, ctx, send } = delivery();
    ctx.prefs.status = true;
    state.link = undefined;
    state.accounts.mockReset().mockResolvedValue([account(1)]);
    const ack = vi.spyOn(ctx.api, 'call').mockResolvedValue(true);
    await board.handle(query('/start'));
    const buttons = send.mock.calls[0][1].buttons!;
    expect(buttons.map((b) => b.text)).toEqual([
      tr.panel,
      tr.status,
      tr.projects,
      tr.sessions,
      tr.reports,
      tr.accounts,
    ]);
    for (const b of buttons) await board.handle(tap(b.callback_data));
    expect(send.mock.calls[1][1].text).toContain(tr.disconnected);
    expect(send.mock.calls[6][1].text).toContain('user1@');
    expect(send.mock.calls[3][1].text).toContain(tr.disconnected);
    expect(ack.mock.calls.every(([, p]) => !p?.text)).toBe(true);
    await board.handle(tap('qw:menu'));
    await board.handle(query('/menu'));
    expect(send.mock.calls[7][1].buttons).toEqual(buttons);
    expect(send.mock.calls[8][1].buttons).toEqual(buttons);
  });
  it('does not read any account for masked or untrusted commands and rejects an old command', async () => {
    const { board, ctx, send } = delivery();
    state.accounts.mockReset();
    vi.spyOn(ctx.api, 'call').mockResolvedValue(true);
    await board.handle(query('/hesaplar'));
    ctx.prefs.status = true;
    ctx.prefs.details = false;
    await board.handle(tap('qw:hesaplar'));
    expect(send.mock.calls.map(([, m]) => m.text)).toEqual([tr.accountsOff, tr.accountsOff]);
    ctx.prefs.details = true;
    for (const overrides of [
      { from: { id: 99, is_bot: false } },
      { chat: { type: 'group', id: 20 } },
      { forward_origin: {} },
      { date: 1 },
    ])
      await board.handle({ ...update, message: { ...query('/hesaplar').message!, ...overrides } });
    await board.handle(tap('qw:hesaplar', { id: 31, is_bot: true }));
    expect(state.accounts).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledTimes(2);
  });
  it('discards a pending account response if privacy or pairing changes', async () => {
    const { board, ctx, send } = delivery();
    ctx.prefs.status = true;
    let current = true;
    ctx.current = () => current;
    state.accounts.mockReset().mockImplementation(async () => {
      current = false;
      return [account(1)];
    });
    await board.handle(query('/hesaplar'));
    expect(send).not.toHaveBeenCalled();
  });
  it('retries the unanswered free-text question after a network failure without blocking another project', async () => {
    const first = setup(),
      second = setup('other', '/other');
    first.t.apply({
      method: 'item/completed',
      params: {
        ...first.params,
        item: {
          ...first.question,
          questions: [{ title: 'Q'.repeat(223), options: [] }],
        },
      },
    });
    second.command();
    const { board, ctx, send } = delivery(first.t, second.t);
    const time = vi.spyOn(Date, 'now').mockReturnValue(1000000);
    try {
      send.mockRejectedValueOnce(new TelegramFault('network', 5)).mockResolvedValueOnce(12);
      await board.tick();
      expect(ctx.failed).toHaveBeenCalledOnce();
      expect(ctx.receipts).toMatchObject([{ message: 12 }]);
      expect(send.mock.calls[0][1].forceReply).toBe(true);
      time.mockReturnValue(1004999);
      await board.tick();
      expect(send).toHaveBeenCalledTimes(2);
      time.mockReturnValue(1005000);
      await Promise.all([board.tick(), board.tick()]);
      expect(send).toHaveBeenCalledTimes(3);
      expect(send.mock.calls[2][1].text).toContain('Q'.repeat(223));
      expect(ctx.receipts).toMatchObject([{ message: 12 }, { message: 15 }]);
      await new Board(ctx).tick();
      expect(send).toHaveBeenCalledTimes(3);
    } finally {
      time.mockRestore();
    }
  });
  it('does not persist a failed reservation or resurrect the reply after the turn ends', async () => {
    const { t, ask } = setup();
    ask();
    const { board, ctx, send } = delivery(t);
    send.mockRejectedValueOnce(new TelegramFault('network'));
    await board.tick();
    expect(ctx.receipts).toEqual([]);
    expect(ctx.save).not.toHaveBeenCalled();
    await new Board(ctx).tick();
    expect(ctx.receipts).toMatchObject([{ message: 15 }]);
    t.invalidate();
    await new Board(ctx).tick();
    expect(send).toHaveBeenCalledTimes(2);
  });
  it('falls back to a plain local notice if Telegram rejects the card', async () => {
    const { t, command } = setup();
    command();
    const { board, send } = delivery(t);
    send.mockRejectedValueOnce(new TelegramFault('rejected'));
    await board.tick();
    await board.tick();
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[1][1]).toEqual({ text: tr.approval + '\n' + tr.local, entities: [] });
  });
  it('reports flags without tickets and upgrades to real controls only with a ticket', async () => {
    const { t, command } = setup();
    t.status = { type: 'active', activeFlags: ['waitingOnApproval', 'waitingOnUserInput'] };
    const { board, send } = delivery(t);
    await board.tick();
    await board.tick();
    expect(send).toHaveBeenCalledTimes(2);
    for (const [, content] of send.mock.calls) {
      expect(content.text).toContain(tr.local);
      expect(keyboard(content)).toBeUndefined();
    }
    command();
    await board.tick();
    expect(send).toHaveBeenCalledTimes(3);
    expect(send.mock.calls[2][1].buttons).toBeDefined();
  });
  it('sends a single non-actionable review notice even if the desktop closed between scans', async () => {
    const { board, send, ctx } = delivery();
    state.link = undefined;
    ctx.prefs.events = ['question'];
    state.notices = [
      { key: 'opaque', decision: 'question' },
      { key: 'other', decision: 'approval' },
    ];
    try {
      await board.tick();
      await new Board(ctx).tick();
      expect(send).toHaveBeenCalledOnce();
      expect(send.mock.calls[0][1].text).toContain(tr.held);
      expect(send.mock.calls[0][1].buttons).toBeUndefined();
    } finally {
      state.notices = [];
    }
  });
});

describe('Telegram concurrency', () => {
  it('isolates two projects, rejects other users, stale and duplicate taps and cleans up after desktop answers', async () => {
    state.account = 'a';
    state.active = true;
    const one = setup(),
      two = setup('other', '/other');
    one.command();
    two.command();
    const rpc = {
      respond: vi.fn(one.resolve),
      request: vi.fn(async (m: string) =>
        m === 'account/read' ? { userId: 'me', account: { type: 'chatgpt' } } : { accountId: 'w' },
      ),
    };
    state.link = {
      rpc,
      index: {
        scope,
        tasks: new Map([
          ['thread', one.t],
          ['other', two.t],
        ]),
      },
    };
    const api = new BotApi('unused');
    const send = vi.spyOn(api, 'send').mockResolvedValueOnce(11).mockResolvedValueOnce(12);
    const edit = vi.spyOn(api, 'editMessage').mockResolvedValue();
    vi.spyOn(api, 'call').mockResolvedValue(true);
    const ctx = {
      api,
      bot: 30,
      owner: 20,
      prefs: {
        ...initialTelegram,
        details: true,
      },
      current: () => true,
      save: vi.fn(),
      text: () => tr,
      receipts: [] as Receipt[],
    };
    const b = new Board(ctx);
    await b.tick();
    await b.tick();
    expect(send).toHaveBeenCalledTimes(2);
    const tap = (id: number, n: number, owner = 20): Update => ({
      update_id: 22,
      callback_query: {
        from: { ...user, id: owner },
        id: 'cb',
        message: { ...message, chat: { type: 'private', id: owner }, from: bot, message_id: id },
        data: send.mock.calls[n][1].buttons![0].callback_data,
      },
    });
    await b.handle(tap(11, 0, 21));
    await b.handle(tap(11, 1));
    expect(rpc.respond).not.toHaveBeenCalled();
    two.resolve();
    await b.handle(tap(12, 1));
    expect(rpc.respond).not.toHaveBeenCalled();
    await Promise.all([b.handle(tap(11, 0)), b.handle(tap(11, 0))]);
    await b.handle(tap(11, 0));
    expect(rpc.respond).toHaveBeenCalledExactlyOnceWith(0, { decision: 'accept' });
    expect(edit).toHaveBeenCalledTimes(2);
    expect(edit.mock.calls[0][2].text).toBe(tr.closed + '\n📁 other');
    expect(edit.mock.calls[1][2].text).toBe(tr.accepted + '\n📁 project');
    const restarted = new Board(ctx);
    await restarted.tick();
    expect(send).toHaveBeenCalledTimes(2);
  });
  it('retires unresolved buttons after a connection or identity change and never resends on restart', async () => {
    state.active = true;
    const { t, command } = setup();
    command();
    const rpc = { respond: vi.fn(), request: vi.fn() };
    const link = { rpc, index: { scope, tasks: new Map([['thread', t]]) } };
    state.link = link;
    const api = new BotApi('unused');
    const send = vi.spyOn(api, 'send').mockResolvedValue(11);
    const edit = vi.spyOn(api, 'editMessage').mockResolvedValue();
    const ctx = {
      api,
      bot: 30,
      owner: 20,
      prefs: {
        ...initialTelegram,
        details: true,
      },
      current: () => true,
      save: vi.fn(),
      text: () => tr,
      receipts: [] as Receipt[],
    };
    const b = new Board(ctx);
    await b.tick();
    state.link = undefined;
    await b.tick();
    expect(edit).toHaveBeenCalledOnce();
    state.link = link;
    const restarted = new Board(ctx);
    await restarted.clean();
    await restarted.tick();
    expect(send).toHaveBeenCalledOnce();
    expect(rpc.respond).not.toHaveBeenCalled();
  });
});

it('masks projects, suppresses remote decisions and status in privacy mode without changing preferences', async () => {
  state.active = true;
  const { t, command, resolve } = setup('thread', '/Confidential');
  command('printf TEST_OK');
  state.link = { rpc: {}, index: { scope, tasks: new Map([['thread', t]]) } };
  const api = new BotApi('unused');
  const send = vi.spyOn(api, 'send').mockResolvedValue(11);
  const edit = vi.spyOn(api, 'editMessage').mockResolvedValue();
  const prefs = {
    ...initialTelegram,
    details: true,
    status: true,
    resume: true,
  };
  const masked = deliveryPreferences(prefs, true);
  const board = new Board({
    api,
    bot: 30,
    owner: 20,
    prefs: masked,
    current: () => true,
    save: vi.fn(),
    text: () => tr,
    receipts: [],
  });
  await board.tick();
  expect(send).toHaveBeenCalledTimes(1);
  expect(send.mock.calls[0][1].text).not.toMatch(/Confidential|TEST_OK|printf|#/);
  expect(send.mock.calls[0][1].buttons).toBeUndefined();
  resolve();
  await board.tick();
  expect(edit).toHaveBeenCalledExactlyOnceWith(20, 11, styled(tr.closed));
  expect(masked).toMatchObject({ status: false, resume: false, details: false });
  expect(deliveryPreferences(prefs, false)).toMatchObject({
    status: true,
    resume: true,
    details: true,
  });
});

describe('Telegram notification content', () => {
  function cardFor(t: DesktopTask) {
    return {
      offer: offers(t, Date.now())[0],
      nonce: 'random',
      message: 7,
      created: Date.now(),
      answers: [] as string[],
    };
  }
  it('puts short choices only in the keyboard and keeps written replies tied to their question', async () => {
    const { t, ask } = setup('secret-id', '/projects/🧪 <Alpha> & Beta');
    ask();
    const api = new BotApi('unused');
    const request = vi.spyOn(api, 'call').mockResolvedValue({ message_id: 7 });
    const content = cardMessage(cardFor(t), tr, true);
    await api.send(20, content, true);
    expect(content.text).not.toMatch(/Blue|Green|#|secret-id/);
    expect(content.text).toContain('🧪 <Alpha> & Beta');
    expect(
      content.entities.map(({ type, offset, length }) => [
        type,
        content.text.slice(offset, offset + length),
      ]),
    ).toEqual([
      ['bold', tr.question],
      ['blockquote', 'Choose color?'],
      ['italic', expect.stringContaining(tr.deadline)],
    ]);
    expect(request).toHaveBeenCalledWith(
      'sendMessage',
      expect.objectContaining({
        text: content.text,
        entities: content.entities,
        protect_content: true,
        disable_notification: true,
        reply_markup: {
          inline_keyboard: [
            [
              { text: 'Blue', callback_data: 'random.0' },
              { text: 'Green', callback_data: 'random.1' },
            ],
          ],
          force_reply: true,
        },
      }),
    );
    await api.editMessage(20, 7, styled(tr.closed));
    expect(request).toHaveBeenLastCalledWith(
      'editMessageText',
      expect.objectContaining({
        text: tr.closed,
        entities: [{ type: 'bold', offset: 0, length: tr.closed.length }],
        reply_markup: { inline_keyboard: [] },
      }),
    );
  });
  it('keeps the command literal, with distinct actions and no written approval', () => {
    const { t, command } = setup();
    const cmd = 'printf "<b>✅ & test</b>"\ncat ./file';
    command(cmd);
    const msg = cardMessage(cardFor(t), tr, true);
    const pre = msg.entities.find((e) => e.type === 'pre')!;
    expect(msg.text.slice(pre.offset, pre.offset + pre.length)).toBe(cmd);
    expect(keyboard(msg)).toEqual({
      inline_keyboard: [
        [{ text: tr.accept, style: 'success', callback_data: 'random.0' }],
        [{ text: tr.cancel, style: 'danger', callback_data: 'random.1' }],
      ],
    });
  });
  it('keeps formatting and controls on the right parts of a large notification', () => {
    const body = join('\n', ...Array.from({ length: 221 }, (_, i) => styled('🧪' + i, 'code')));
    const buttons = [{ text: 'select', callback_data: 'abc' }];
    const parts = messageParts({ ...body, buttons, forceReply: true });
    expect(parts.map((p) => p.text).join('')).toBe(body.text);
    expect(
      parts.flatMap((p) => p.entities.map((e) => p.text.slice(e.offset, e.offset + e.length))),
    ).toEqual(body.text.split('\n'));
    expect(parts.every((p) => p.entities.length <= 90)).toBe(true);
    expect(parts.slice(0, -1).every((p) => !keyboard(p))).toBe(true);
    expect(keyboard(parts.at(-1)!)).toMatchObject({
      inline_keyboard: [buttons],
      force_reply: true,
    });
    expect(summary([styled(tr.done), styled(tr.done)], tr.status).text).toBe(
      tr.status + '\n\n' + tr.done + ' ×2',
    );
  });
  it('displays long questions, maps numbered taps to original labels and accepts free replies', async () => {
    const { t, params, thread, turn } = setup('thread', '/projects/team_name');
    const title = 'Bu sürümü doğrulamak için hangi paketi kullanalım? ' + 'Ayrıntı · '.repeat(18);
    const options = [
      'Uygulama içinden onaylayarak sonraki sürüme geçmek istiyorum',
      'Sürümü indirip çalışma bitince manuel kontrol etmek istiyorum',
    ];
    const item = { type: 'agentMessage', id: 'long', questions: [{ title, options }] };
    t.apply({ method: 'item/completed', params: { ...params, item } });
    const rpc = {
      respond: vi.fn(),
      request: vi.fn(async (m: string) => {
        if (m === 'thread/read') return { thread };
        if (m === 'thread/turns/list') return { data: [{ ...turn, items: [item] }] };
        if (m === 'thread/goal/get') return { goal: null };
        if (m === 'turn/steer') return { turnId: 't' };
        throw Error(m);
      }),
    };
    const card = cardFor(t);
    const { text, buttons } = cardMessage(card, tr, true);
    for (const token of [
      '📁 team_name',
      title,
      '1. ' + options[0],
      '2. ' + options[1],
      tr.reply,
      tr.deadline,
    ])
      expect(text).toContain(token);
    expect(text).not.toContain('#');
    expect(buttons?.map((b) => b.text)).toEqual(['1. seçenek', '2. seçenek']);
    const selected = answer(
      card,
      {
        update_id: 101,
        callback_query: {
          id: 'x',
          message: { ...message, from: bot, message_id: 7 },
          from: user,
          data: buttons![1].callback_data,
        },
      },
      30,
    );
    expect(selected).toBe(options[1]);
    expect(await deliver(rpc, card.offer, [selected!], () => true)).toBe(true);
    expect(rpc.request).toHaveBeenCalledWith(
      'turn/steer',
      expect.objectContaining({ input: [{ type: 'text', text: options[1] }] }),
    );
    const masked = cardMessage(card, tr, false);
    expect(masked.buttons).toBeUndefined();
    expect(masked.text).not.toContain(title);
    expect(masked.text).not.toContain('team_name');
  });
  it('numbers multi-part questions and shows descriptions without changing the decision value', () => {
    const { t, prompt } = setup();
    prompt('item/tool/requestUserInput', {
      questions: [
        {
          id: 'a',
          isSecret: false,
          isOther: false,
          question: 'Which version?',
          options: [{ label: 'Stable', description: 'Latest tested version' }],
        },
        { id: 'b', isSecret: false, isOther: true, question: 'Release notes?', options: null },
      ],
    });
    const card = cardFor(t);
    const first = cardMessage(card, en, true);
    expect(first.text).toContain('1/2');
    expect(first.text).toContain('Stable — Latest tested version');
    expect(first.text).not.toContain(en.reply);
    card.answers.push('Stable');
    const second = cardMessage(card, en, true);
    expect(second.text).toContain('2/2');
    expect(second.text).toContain('Release notes?');
    expect(second.text).toContain(en.reply);
    expect(second.buttons).toEqual([]);
    expect(keyboard(second)).toEqual({ force_reply: true });
  });
  it('handles multiple files, moves and a grant root without sharing diffs', () => {
    const { t, params, prompt } = setup();
    t.apply({
      method: 'item/started',
      params: {
        ...params,
        item: {
          type: 'fileChange',
          id: 'i',
          changes: [
            {
              path: '/project/a.ts',
              kind: { type: 'update', move_path: '/project/b.ts' },
              diff: 'UNSENT',
            },
            { path: 'old.ts', kind: { type: 'delete' }, diff: 'UNSENT' },
          ],
        },
      },
    });
    prompt('item/fileChange/requestApproval', { grantRoot: '/project', reason: 'Rename files' });
    const { text, buttons } = cardMessage(cardFor(t), tr, true);
    expect(text).toContain('a.ts → b.ts');
    expect(text).toContain('Sil · old.ts');
    expect(text).toContain('/project');
    expect(text).not.toContain('UNSENT');
    expect(buttons?.map((b) => b.text)).toEqual([tr.accept, tr.decline, tr.cancel]);
  });
  it('renders only requested filesystem permissions and grants them for this turn', () => {
    const { t, prompt } = setup();
    const fileSystem = {
      read: ['/first'],
      write: ['/second'],
      entries: [{ access: 'read', path: { type: 'glob_pattern', pattern: 'docs/*.md' } }],
    };
    prompt('item/permissions/requestApproval', {
      permissions: { network: null, fileSystem },
      reason: 'Read docs',
    });
    const card = cardFor(t);
    const { text, buttons } = cardMessage(card, tr, true);
    for (const token of ['Read docs', 'Okuma · /first', 'Yazma · /second', 'docs/*.md'])
      expect(text).toContain(token);
    expect(buttons?.map((b) => b.text)).toEqual([tr.grant, tr.decline]);
    expect(decisionBody(card.offer.prompt!, ['accept'])).toEqual({
      permissions: { fileSystem },
      scope: 'turn',
    });
    expect(decisionBody(card.offer.prompt!, ['decline'])).toEqual({
      permissions: {},
      scope: 'turn',
    });
  });
  it('splits long bodies without losing text or cutting a surrogate pair', () => {
    const raw = 'a'.repeat(3999) + '🙂' + 'b'.repeat(4800);
    const chunks = messageParts(styled(raw, 'pre'));
    expect(chunks.map((part) => part.text).join('')).toBe(raw);
    expect(chunks.every(({ text }) => text.length <= 4000 && text.isWellFormed())).toBe(true);
  });
});

it.each(['button', '/status'])(
  'refreshes expired requests via %s and rejects original buttons',
  async (via) => {
    const { t, ask } = setup();
    ask();
    state.active = true;
    const rpc = { respond: vi.fn(), request: vi.fn() };
    state.link = { rpc, index: { scope, tasks: new Map([['thread', t]]) } };
    const api = new BotApi('unused');
    let id = 100;
    const send = vi.spyOn(api, 'send').mockImplementation(async () => ++id);
    const edit = vi.spyOn(api, 'editMessage').mockResolvedValue();
    vi.spyOn(api, 'call').mockResolvedValue(true);
    const b = new Board({
      api,
      bot: 30,
      owner: 20,
      prefs: { ...initialTelegram, details: true, status: true },
      current: () => true,
      save: vi.fn(),
      text: () => tr,
      receipts: [],
    });
    const time = vi.spyOn(Date, 'now').mockReturnValue(1000000);
    try {
      await b.tick();
      expect(send.mock.calls[0][1].text).toContain('Choose color?');
      time.mockReturnValue(1300001);
      await b.tick();
      expect(edit.mock.calls[0][2].text).toContain(tr.expired);
      expect(edit.mock.calls[0][2].text).toContain('Choose color?');
      expect(send).toHaveBeenCalledOnce();
      const refresh = edit.mock.calls[0][2].buttons!;
      expect(refresh).toEqual([{ text: tr.refresh, callback_data: 'status', style: 'primary' }]);
      await b.handle(
        via === 'button'
          ? {
              update_id: 80,
              callback_query: {
                from: user,
                id: 'refresh',
                message: { ...message, from: bot, message_id: 101 },
                data: refresh[0].callback_data,
              },
            }
          : { update_id: 80, message: { ...message, text: '/status', date: 1300 } },
      );
      expect(send.mock.calls[2][1].text).toContain('Choose color?');
      expect(send.mock.calls[2][1].buttons![0].callback_data).not.toEqual(
        send.mock.calls[0][1].buttons![0].callback_data,
      );
      expect(send.mock.calls[1][1].text).toContain(tr.status);
      await b.handle({
        update_id: 81,
        callback_query: {
          from: user,
          id: 'cb',
          message: { ...message, from: bot, message_id: 101 },
          data: send.mock.calls[0][1].buttons![0].callback_data,
        },
      });
      expect(rpc.request).not.toHaveBeenCalled();
      await b.tick();
      expect(send).toHaveBeenCalledTimes(3);
    } finally {
      time.mockRestore();
    }
  },
);

describe('Telegram message lifecycle', () => {
  it.each([tr, en])(
    'formats every notice and final state without repeating private contents ($status)',
    (w) => {
      const { t, command } = setup('hidden-thread', '/work/Example');
      command();
      const card = {
        offer: offers(t, Date.now())[0],
        answers: [],
        message: 12,
        nonce: 'random',
        created: Date.now(),
      };
      const results: Result[] = [
        'closed',
        'expired',
        'next',
        'resolved',
        'check',
        'accepted',
        'declined',
        'cancelled',
        'granted',
        'resumed',
      ];
      const notices = [
        'question',
        'approval',
        'done',
        'paused',
        'error',
        'quota',
        'account',
        'lost',
        'disconnected',
        'paired',
        'test',
        'empty',
        'closed',
      ] as const;
      for (const event of notices) {
        const message = notification(event, w);
        expect(message.text.split('\n')[0]).toBe(w[event]);
        expect(message.entities[0]).toEqual({ type: 'bold', offset: 0, length: w[event].length });
        expect(message.text).not.toContain('#');
        expect(keyboard(message)).toBeUndefined();
      }
      for (const result of results) {
        const message = outcomeMessage(card, w, true, result, false);
        expect(message.text).toBe(
          [w[result], '📁 Example', result === 'check' && w.checkHelp].filter(Boolean).join('\n'),
        );
        expect(message.entities).toEqual([{ type: 'bold', offset: 0, length: w[result].length }]);
        expect(keyboard(message)).toBeUndefined();
        expect(outcomeMessage(card, w, false, result, false).text).not.toMatch(
          /Example|hidden-thread|#|Choose color/,
        );
      }
    },
  );

  it('quotes only the actual question and confirmed button, including the current page of a series', () => {
    const { t, prompt } = setup();
    const choice = 'Yayımla, kurulumu bana bırak';
    prompt('item/tool/requestUserInput', {
      questions: [
        { id: 'a', question: 'İlk soru?', isSecret: false, isOther: true, options: null },
        {
          id: 'b',
          question: 'Arka plan. '.repeat(25) + 'Sürümü yayımlayayım mı?',
          isSecret: false,
          isOther: true,
          options: [{ label: choice }],
        },
      ],
    });
    const card = {
      offer: offers(t, Date.now())[0],
      answers: ['private'],
      message: 7,
      nonce: 'n',
      created: Date.now(),
    };
    const receipt = outcomeMessage(card, tr, true, 'resolved', false, choice);
    expect(receipt.text).toBe(tr.resolved + '\n📁 project\n\nSürümü yayımlayayım mı?\n↳ ' + choice);
    expect(receipt.entities.map((e) => e.type)).toEqual(['bold', 'blockquote', 'bold']);
    expect(keyboard(receipt)).toBeUndefined();
    expect(outcomeMessage(card, tr, false, 'resolved', true, choice)).toEqual(styled(tr.resolved));
    expect(outcomeMessage(card, tr, true, 'check', true, choice).text).not.toContain(choice);
    expect(outcomeMessage(card, tr, true, 'resolved', true, 'private').text).not.toContain(
      'private',
    );
  });

  it('shortens a long question without repeating the written reply', async () => {
    const { t, prompt, resolve } = setup();
    prompt('item/tool/requestUserInput', {
      questions: [
        {
          id: 'detail',
          isSecret: false,
          isOther: true,
          question: 'Question '.repeat(900),
          options: null,
        },
      ],
    });
    state.active = true;
    const rpc = {
      respond: vi.fn(resolve),
      request: vi.fn(async (m: string) =>
        m === 'account/read' ? { userId: 'me', account: { type: 'chatgpt' } } : { accountId: 'w' },
      ),
    };
    state.link = { rpc, index: { scope, tasks: new Map([['thread', t]]) } };
    const api = new BotApi('unused');
    let id = 10;
    const call = vi
      .spyOn(api, 'call')
      .mockImplementation(async (method) =>
        method === 'sendMessage' ? { message_id: ++id } : true,
      );
    const b = new Board({
      api,
      owner: 20,
      bot: 30,
      prefs: { ...initialTelegram, details: true },
      current: () => true,
      text: () => tr,
      save: vi.fn(),
      receipts: [],
    });
    await b.tick();
    const parts = call.mock.calls.map(([, body]) => body!);
    expect(parts.length).toBeGreaterThan(2);
    expect(
      parts.slice(0, -1).every((p) => !p.reply_markup && !String(p.text).includes(tr.question)),
    ).toBe(true);
    expect(
      parts
        .slice(0, -1)
        .map((p) => p.text)
        .join(''),
    ).toContain('Question '.repeat(900));
    expect(parts.at(-1)).toMatchObject({
      reply_markup: { force_reply: true },
      reply_parameters: { message_id: 11 },
      text: expect.stringContaining(tr.question),
    });
    await b.handle({
      update_id: 123,
      message: {
        ...message,
        date: Math.floor(Date.now() / 1000),
        text: 'private reply',
        reply_to_message: { ...message, from: bot, message_id: id },
      },
    });
    expect(rpc.respond).toHaveBeenCalledExactlyOnceWith(0, {
      answers: { detail: { answers: ['private reply'] } },
    });
    expect(call).toHaveBeenLastCalledWith(
      'editMessageText',
      expect.objectContaining({
        message_id: id,
        text: tr.resolved + '\n📁 project\n\n' + 'Question '.repeat(9).trimEnd() + '…',
        reply_markup: { inline_keyboard: [] },
      }),
    );
  });

  it('attaches the resume button to a verified pause without requiring a status command', async () => {
    const { t, thread, turn } = setup();
    const goal = { status: 'paused', createdAt: 10, objective: 'private' };
    state.active = true;
    const rpc = {
      request: vi.fn(async (m: string) => {
        if (m === 'thread/read') return { thread: { ...thread, status: t.status } };
        if (m === 'thread/turns/list') return { data: [{ ...turn, status: 'interrupted' }] };
        return { goal };
      }),
    };
    state.link = { rpc, index: { scope, tasks: new Map([['thread', t]]) } };
    const api = new BotApi('unused');
    const send = vi.spyOn(api, 'send').mockResolvedValue(11);
    const edit = vi.spyOn(api, 'editMessage').mockResolvedValue();
    const b = new Board({
      api,
      owner: 20,
      bot: 30,
      prefs: { ...initialTelegram, details: true, status: true, resume: true, events: ['paused'] },
      current: () => true,
      text: () => tr,
      save: vi.fn(),
      receipts: [],
    });
    await b.tick();
    t.operation = 'interrupted';
    t.status = { type: 'idle' };
    t.goal = 'paused';
    await b.tick();
    expect(send).toHaveBeenCalledOnce();
    const content = send.mock.calls[0][1];
    expect(content.text).not.toMatch(/private|#|\/status/);
    expect(content.buttons).toEqual([
      { text: tr.resume, style: 'primary', callback_data: expect.any(String) },
    ]);
    t.goal = 'active';
    await b.tick();
    expect(edit.mock.calls[0][2].text).toBe(tr.closed + '\n📁 project');
    expect(rpc.request).not.toHaveBeenCalledWith('thread/goal/set', expect.anything());
  });
});

describe('/oturumlar', () => {
  function session() {
    state.account = 'a';
    state.active = true;
    const first = setup('one', '/private/same'),
      second = setup('two', '/private/same');
    second.t.status = { type: 'idle' };
    second.t.operation = 'completed';
    const tasks = new Map([
      ['one', first.t],
      ['two', second.t],
    ]);
    const history = new Map<string, object[]>();
    let workspace = 'w';
    const writes = vi.fn();
    const rpc = {
      request: vi.fn(async (method: string, p: Record<string, unknown> = {}) => {
        if (method === 'account/read') return { userId: 'me', account: { type: 'chatgpt' } };
        if (method === 'account/rateLimits/read') return { accountId: workspace };
        const id = String(p.threadId),
          t = id === 'two' ? second.t : tasks.get(id)!;
        if (method === 'thread/resume') {
          writes(method, p);
          t.status = { type: 'idle' };
          tasks.set(id, t);
          return { thread: { id, cwd: t.cwd, status: t.status } };
        }
        if (method === 'thread/read')
          return {
            thread: {
              id,
              cwd: t.cwd,
              status: t.status,
              name: 'Chat ' + id,
              canAcceptDirectInput: true,
            },
          };
        if (method === 'thread/turns/list')
          return { data: history.get(id) ?? [{ id: t.turnId, status: t.operation, items: [] }] };
        writes(method, p);
        if (method === 'turn/start') return { turn: { id: 'new-turn' } };
        if (method === 'turn/steer') return { turnId: t.turnId };
        throw Error('unexpected method');
      }),
      respond: vi.fn(),
    };
    state.link = { rpc, index: { scope, tasks, complete: true } };
    const api = new BotApi('unused');
    const send = vi.spyOn(api, 'send').mockImplementation(async () => ++index);
    let index = 100;
    vi.spyOn(api, 'call').mockResolvedValue(true);
    vi.spyOn(api, 'editMessage').mockResolvedValue();
    const ctx = {
      api,
      owner: 20,
      bot: 30,
      current: () => true,
      prefs: { ...initialTelegram, details: true, status: true },
      text: () => tr,
      receipts: [] as Receipt[],
      follows: [] as Follow[],
      save: vi.fn(),
    };
    const board = new Board(ctx);
    const now = () => Math.floor(Date.now() / 1000);
    const list = () =>
      board.handle({ update_id: 1, message: { ...message, text: '/oturumlar', date: now() } });
    const target = (id: number) => ({ ...message, from: bot, message_id: id });
    const pick = (n: number, menu = 101) =>
      board.handle({
        update_id: 2,
        callback_query: {
          id: 'tap',
          from: user,
          data: send.mock.calls[0][1].buttons![n].callback_data,
          message: target(menu),
        },
      });
    const reply = (id = 102, from = user) =>
      board.handle({
        update_id: 3,
        message: {
          ...message,
          from,
          date: now(),
          text: 'Please test this',
          message_id: 42,
          reply_to_message: target(id),
        },
      });
    return {
      ctx,
      board,
      send,
      first,
      second,
      list,
      pick,
      reply,
      history,
      tasks,
      rpc,
      writes,
      change: () => {
        workspace = 'other';
      },
    };
  }
  it('keeps menu commands out of a session prompt and routes a menu selection to real session choices', async () => {
    const { board, send, writes, reply } = session();
    await board.handle({
      update_id: 0,
      callback_query: {
        id: 'choose',
        from: user,
        data: 'qw:oturumlar',
        message: { ...message, from: bot },
      },
    });
    expect(send.mock.calls[0][1].buttons![0].callback_data).toMatch(/^ot\./);
    await board.handle({
      update_id: 1,
      callback_query: {
        id: 'pick',
        from: user,
        data: send.mock.calls[0][1].buttons![0].callback_data,
        message: { ...message, message_id: 101, from: bot },
      },
    });
    state.accounts.mockReset().mockResolvedValue([]);
    for (const text of ['/menu', '/hesaplar', '/hesaplar@bot']) {
      await board.handle({
        update_id: 2,
        message: {
          ...message,
          date: Math.floor(Date.now() / 1000),
          text,
          reply_to_message: { ...message, from: bot, message_id: 102 },
        },
      });
    }
    expect(writes).not.toHaveBeenCalled();
    await reply(102);
    expect(writes).toHaveBeenCalledOnce();
  });
  it('selects the right same-project idle conversation, follows the exact turn across restart and excludes tool output', async () => {
    const { list, pick, reply, ctx, send, writes, history } = session();
    await list();
    const menu = send.mock.calls[0][1];
    expect(menu.text).toContain('same · Chat one');
    expect(menu.text).toContain('same · Chat two');
    expect(menu.text).not.toContain('/private');
    expect(menu.buttons?.[0].callback_data).not.toBe(menu.buttons?.[1].callback_data);
    await pick(1);
    expect(send.mock.calls[1][1].forceReply).toBe(true);
    await Promise.all([reply(), reply()]);
    expect(writes).toHaveBeenCalledExactlyOnceWith(
      'turn/start',
      expect.objectContaining({
        threadId: 'two',
        input: [{ type: 'text', text: 'Please test this' }],
        clientUserMessageId: expect.any(String),
      }),
    );
    expect(ctx.follows).toMatchObject([{ thread: 'two', turn: 'new-turn', reply: 42 }]);
    expect(JSON.stringify(ctx.follows)).not.toMatch(/private|Please test|Chat two/);
    history.set('two', [
      { id: 'other', status: 'completed', items: [{ type: 'agentMessage', text: 'unrelated' }] },
      {
        id: 'new-turn',
        status: 'completed',
        items: [
          { type: 'agentMessage', text: 'in progress', phase: 'commentary' },
          { type: 'commandExecution', text: ['sensitive'] },
          { type: 'agentMessage', text: 'The result.', phase: 'final_answer' },
        ],
      },
    ]);
    const restored = new Board(ctx);
    await restored.tick();
    await restored.tick();
    expect(send).toHaveBeenCalledTimes(4);
    expect(send.mock.calls.at(-1)?.[1].text).toBe(tr.final + '\n📁 same · Chat two\n\nThe result.');
    expect(send.mock.calls.at(-1)?.[3]).toBe(42);
    expect(ctx.follows).toEqual([]);
  });
  it('steers only the selected active turn, accepts a second project in parallel and rejects repeated selections', async () => {
    const { list, pick, reply, ctx, writes } = session();
    await list();
    await pick(0);
    await pick(1);
    await pick(0);
    await reply(103);
    await reply(102);
    await reply(102);
    expect(writes.mock.calls.map(([m, p]) => [m, p.threadId])).toEqual([
      ['turn/start', 'two'],
      ['turn/steer', 'one'],
    ]);
    expect(writes.mock.calls[1][1].expectedTurnId).toBe('t');
    expect(ctx.follows).toHaveLength(2);
  });
  it.each([
    'expired',
    'other user',
    'changed account',
    'other turn',
    'reconnected',
    'approval',
    'wrong message',
    'newer history',
  ])('does not write on %s', async (reason) => {
    const { first, list, pick, reply, writes, change, tasks, history } = session();
    await list();
    await pick(0);
    const time = vi.spyOn(Date, 'now');
    try {
      if (reason === 'expired') time.mockReturnValue(Date.now() + 301000);
      if (reason === 'changed account') change();
      if (reason === 'other turn') first.t.turnId = 'replacement';
      if (reason === 'reconnected') tasks.set('one', setup('one', '/private/same').t);
      if (reason === 'approval') first.command();
      if (reason === 'newer history') history.set('one', [{ id: 'x', status: 'inProgress' }]);
      await reply(
        reason === 'wrong message' ? 999 : 102,
        reason === 'other user' ? { ...user, id: 21 } : user,
      );
      expect(writes).not.toHaveBeenCalled();
    } finally {
      time.mockRestore();
    }
  });
  it('keeps a private approval in its original flow and follows it without answering', async () => {
    const { list, pick, reply, first, send, rpc, writes, ctx } = session();
    first.command();
    await list();
    await pick(0);
    await reply();
    expect(send.mock.calls[1][1].text).toContain(tr.useCard);
    expect(send.mock.calls[2][1].buttons).toBeDefined();
    expect(rpc.respond).not.toHaveBeenCalled();
    expect(writes).not.toHaveBeenCalled();
    expect(ctx.follows).toMatchObject([{ thread: 'one', turn: 't' }]);
  });
  it('only attaches an unloaded decision after a fresh user message for its exact saved turn', async () => {
    const { list, pick, reply, second, send, writes, tasks } = session();
    tasks.delete('two');
    second.t.status = { type: 'notLoaded' };
    second.t.operation = 'interrupted';
    state.held = [
      { thread: 'two', turn: 't', project: fingerprint(second.t.cwd), decision: 'question' },
    ];
    try {
      await list();
      expect(send.mock.calls[0][1].text).toContain(tr.held);
      await pick(0);
      expect(writes).not.toHaveBeenCalled();
      await reply();
      expect(writes.mock.calls.map(([method, p]) => [method, p.threadId])).toEqual([
        ['thread/resume', 'two'],
        ['turn/start', 'two'],
      ]);
    } finally {
      state.held = [];
    }
  });
  it('subscribes on selection without sending input and waits for the correct account', async () => {
    const { list, pick, first, send, history, board, writes } = session();
    await list();
    await pick(0);
    first.t.operation = 'completed';
    first.t.status = { type: 'idle' };
    history.set('one', [
      {
        id: 't',
        status: 'completed',
        items: [{ type: 'agentMessage', phase: 'final_answer', text: 'Only this turn' }],
      },
    ]);
    state.account = 'different';
    await board.tick();
    expect(send).toHaveBeenCalledTimes(2);
    state.account = 'a';
    await board.tick();
    expect(send.mock.calls.at(-1)?.[1].text).toContain('Only this turn');
    expect(writes).not.toHaveBeenCalled();
  });
  it('sends one final instead of a duplicate done notification, even if Telegram rejects the original reply', async () => {
    const { ctx, board, list, pick, first, send, history } = session();
    ctx.prefs.events = ['done'];
    ctx.prefs.group = false;
    await list();
    await pick(0);
    await board.tick();
    first.t.operation = 'completed';
    first.t.status = { type: 'idle' };
    history.set('one', [
      { id: 't', status: 'completed', items: [{ type: 'agentMessage', text: '**Sonuç**' }] },
    ]);
    send.mockRejectedValueOnce(new TelegramFault('rejected'));
    await board.tick();
    await board.tick();
    expect(send).toHaveBeenCalledTimes(4);
    expect(send.mock.calls[3][1]).toEqual({
      text: tr.final + '\n📁 same · Chat one\n\nSonuç',
      entities: [],
    });
    expect(send.mock.calls[3][3]).toBeUndefined();
    expect(ctx.follows).toHaveLength(0);
  });
  it('lists parked projects without offering input or opening Codex while waiting for quota', async () => {
    const { list, send, rpc } = session();
    state.parked = ['project a', 'project b'];
    state.link = null;
    try {
      await list();
      const menu = send.mock.calls[0][1];
      expect(menu.text).toContain('1. project a\n2. project b');
      expect(menu.text).toContain(tr.parked);
      expect(menu.buttons).toBeUndefined();
      expect(rpc.request).not.toHaveBeenCalled();
    } finally {
      state.parked = [];
    }
  });
  it('reads older results one page at a time and never forwards a newer answer', async () => {
    const { list, pick, reply, board, send, rpc } = session();
    await list();
    await pick(1);
    await reply();
    const read = rpc.request.getMockImplementation()!;
    rpc.request.mockImplementation(async (method, p) => {
      if (method !== 'thread/turns/list') return read(method, p);
      const older = p?.cursor === 'older';
      return {
        data: [
          {
            id: older ? 'new-turn' : 'other',
            status: 'completed',
            items: [{ type: 'agentMessage', text: older ? 'right result' : 'wrong result' }],
          },
        ],
        nextCursor: older ? null : 'older',
      };
    });
    await board.tick();
    expect(send).toHaveBeenCalledTimes(3);
    await board.tick();
    expect(send.mock.calls.at(-1)?.[1].text).toContain('right result');
  });
  it('formats headings, lists, inline code and literal code blocks with valid Telegram offsets', () => {
    const body = [
      '## Sonuç ✨',
      '',
      '- **Başarılı** · `komut`',
      '',
      '```ts',
      '  const örnek = "**literal**";',
      '```',
      '',
      '| A | B |',
      '|---|---|',
      '| 1 | 2 |',
    ].join('\n');
    const parts = finalParts(body);
    expect(parts).toHaveLength(1);
    const m = finalMessage(tr.final, 'proje', 'Örnek 🚀', parts, 0);
    expect(m.text).toContain('Sonuç ✨\n\n• Başarılı · komut');
    expect(m.entities.map((e) => [e.type, m.text.slice(e.offset, e.offset + e.length)])).toEqual([
      ['bold', tr.final],
      ['bold', 'Sonuç ✨'],
      ['bold', 'Başarılı'],
      ['code', 'komut'],
      ['pre', '  const örnek = "**literal**";'],
      ['pre', '| A | B |\n|---|---|\n| 1 | 2 |'],
    ]);
  });
  it('keeps normal code blocks intact and splits oversized ones without losing Unicode or indentation', () => {
    const code = '  🚀 hello\n'.repeat(800).trimEnd();
    const parts = finalParts('a'.repeat(3400) + '\n\n```\n' + code + '\n```');
    expect(parts[0].text).toBe('a'.repeat(3400));
    expect(
      parts
        .slice(1)
        .map((m) => m.text)
        .join(''),
    ).toBe(code);
    parts.forEach((part, i) => {
      const msg = finalMessage(tr.final, 'project', '🚀'.repeat(300), parts, i);
      expect(msg.text.length).toBeLessThanOrEqual(4000);
      if (i) expect(part.entities).toEqual([{ type: 'pre', offset: 0, length: part.text.length }]);
    });
  });
  it('does not expose sessions with details or status disabled', async () => {
    for (const option of ['details', 'status'] as const) {
      const { ctx, list, send, rpc } = session();
      ctx.prefs[option] = false;
      await list();
      expect(send.mock.calls[0][1].text).toBe(tr.sessionsOff);
      expect(rpc.request).not.toHaveBeenCalled();
    }
  });
  it('resumes multipart delivery at the first unconfirmed part and never repeats a command', async () => {
    const { list, pick, reply, send, ctx, history, writes, board } = session();
    await list();
    await pick(1);
    await reply();
    history.set('two', [
      {
        id: 'new-turn',
        status: 'completed',
        items: [{ type: 'agentMessage', text: 'x'.repeat(9000) }],
      },
    ]);
    send
      .mockResolvedValueOnce(333)
      .mockResolvedValueOnce(334)
      .mockRejectedValueOnce(new TelegramFault('network'));
    await board.tick();
    expect(ctx.follows[0].sent).toBe(2);
    await new Board(ctx).tick();
    expect(
      send.mock.calls
        .slice(3)
        .map(([, content]) => content.text)
        .slice(0, 3)
        .map((text, i) => {
          const header = tr.final + ' · ' + (i + 1) + '/3\n📁 same · Chat two\n\n';
          expect(text.startsWith(header)).toBe(true);
          return text.slice(header.length);
        })
        .join(''),
    ).toContain('x'.repeat(9000));
    expect(send.mock.calls.at(-1)?.[1]).toEqual(send.mock.calls.at(-2)?.[1]);
    expect(ctx.follows).toEqual([]);
    expect(writes).toHaveBeenCalledOnce();
  });
  it('does not treat intermediate messages, questions or failed results as a final answer', () => {
    for (const extra of [
      { phase: 'commentary' },
      { phase: 'partial_answer' },
      { delivery: 'async' },
      { questions: [{}] },
    ])
      expect(
        finalText({
          id: 'a',
          status: 'completed',
          items: [{ type: 'agentMessage', text: 'secret', ...extra }],
        }),
      ).toBeUndefined();
    expect(
      finalText({ id: 'a', status: 'failed', items: [{ type: 'agentMessage', text: 'secret' }] }),
    ).toBeUndefined();
  });
});
