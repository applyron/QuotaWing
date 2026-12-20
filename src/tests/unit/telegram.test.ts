import { describe, expect, it, vi } from 'vitest';
import { BotApi, privateSender, type Update } from '../../telegram/api';
import { pairingMatch, deliveryPreferences } from '../../telegram/service';
import { Board, type Receipt } from '../../telegram/board';
import { answer, deliver, offers, stillCurrent } from '../../telegram/actions';
import { tr } from '../../telegram/text';
import { DesktopTask } from '../../codex/desktop/tasks';
import { decisionBody, questions } from '../../codex/desktop/prompts';
import { fingerprint } from '../../codex/desktop/recovery';
import { initialTelegram } from '../../types/telegram';

const state = vi.hoisted(() => ({ link: undefined as unknown, active: true, account: 'a' }));
vi.mock('../../codex/desktop/service', () => ({ sharedDesktop: { connection: () => state.link } }));
vi.mock('../../codex/desktop/managed', () => ({
  managedInstance: () => ({ identity: () => state.active }),
}));
vi.mock('../../codex/desktop/publishQuota', () => ({ matchesDesktopAccount: () => state.active }));
vi.mock('../../codex/codexAdapter/pendingActivation', () => ({
  readPendingCodexActivation: async () => null,
}));
vi.mock('../../codex/codexAccountStore', () => ({
  CodexAccountStore: { getActiveAccount: async () => ({ id: state.account, accountId: 'w' }) },
}));
vi.mock('../../codex/codexAdapter/localSettings', () => ({}));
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
  it('keeps secrets, unsupported actions, command chains and persistent grants local', () => {
    for (const title of [
      'Parola girin',
      'Your API key',
      'Visit https://example.org',
      'Şifre?',
      'name@example.org',
    ])
      expect(questions([{ title, options: null }], false)).toBeUndefined();
    expect(
      questions(
        [{ id: 'x', question: 'Name?', isSecret: true, isOther: true, options: null }],
        true,
      ),
    ).toBeUndefined();
    for (const cmd of [
      'date; pwd',
      'rm -rf demo',
      'printf $TOKEN',
      "/usr/bin/bash -lc 'pwd; pwd'",
      'pwd\nwhoami',
    ]) {
      const { t, command } = setup();
      command(cmd);
      expect(offers(t, 0)[0].prompt).toBeUndefined();
    }
    const { t, command } = setup();
    command("/usr/bin/bash -lc 'printf TEST_OK'");
    const p = offers(t, 0)[0].prompt!;
    expect(decisionBody(p, ['accept'])).toEqual({ decision: 'accept' });
    expect(decisionBody(p, ['cancel'])).toEqual({ decision: 'cancel' });
    expect(decisionBody(p, ['decline'])).toBeUndefined();
    expect(decisionBody(p, ['acceptForSession'])).toBeUndefined();
  });
  it('permits a limited file summary, never the diff or a root grant', () => {
    for (const [path, root, ok] of [
      ['demo.txt', null, true],
      ['../demo.txt', null, false],
      ['demo.txt', '/tmp', false],
      ['.env', null, false],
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
      expect(!!p).toBe(ok);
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
    const edit = vi.spyOn(api, 'closeMessage').mockResolvedValue();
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
        data: send.mock.calls[n][3]![0].callback_data,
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
    const edit = vi.spyOn(api, 'closeMessage').mockResolvedValue();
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
  const { t, command } = setup('thread', '/Confidential');
  command('printf TEST_OK');
  state.link = { rpc: {}, index: { scope, tasks: new Map([['thread', t]]) } };
  const api = new BotApi('unused');
  const send = vi.spyOn(api, 'send').mockResolvedValue(11);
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
  expect(send.mock.calls[0][1]).not.toMatch(/Confidential|TEST_OK|printf/);
  expect(send.mock.calls[0][3]).toBeUndefined();
  expect(masked).toMatchObject({ status: false, resume: false, details: false });
  expect(deliveryPreferences(prefs, false)).toMatchObject({
    status: true,
    resume: true,
    details: true,
  });
});
