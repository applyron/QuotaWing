import { describe, expect, it, vi } from 'vitest';
import { BotApi, privateSender, type Update } from '../../telegram/api';
import { pairingMatch, deliveryPreferences } from '../../telegram/service';
import { Board, type Receipt } from '../../telegram/board';
import { answer, deliver, offers, stillCurrent } from '../../telegram/actions';
import { tr, en } from '../../telegram/text';
import { cardMessage, messageParts } from '../../telegram/messages';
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
      'Proje · team_name',
      'Görev #',
      title,
      '1. ' + options[0],
      '2. ' + options[1],
      tr.reply,
      tr.deadline,
    ])
      expect(text).toContain(token);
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
    const chunks = messageParts(raw);
    expect(chunks.join('')).toBe(raw);
    expect(chunks.every((c) => c.length <= 4000 && c.isWellFormed())).toBe(true);
  });
});

it('reissues an expired unanswered request only after /status and rejects the original button', async () => {
  const { t, ask } = setup();
  ask();
  state.active = true;
  const rpc = { respond: vi.fn(), request: vi.fn() };
  state.link = { rpc, index: { scope, tasks: new Map([['thread', t]]) } };
  const api = new BotApi('unused');
  let id = 100;
  const send = vi.spyOn(api, 'send').mockImplementation(async () => ++id);
  const edit = vi.spyOn(api, 'closeMessage').mockResolvedValue();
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
    expect(send.mock.calls[0][1]).toContain('Choose color?');
    time.mockReturnValue(1300001);
    await b.tick();
    expect(edit.mock.calls[0][2]).toContain('/status');
    expect(edit.mock.calls[0][2]).toContain('Choose color?');
    expect(send).toHaveBeenCalledOnce();
    await b.handle({ update_id: 80, message: { ...message, text: '/status', date: 1300 } });
    expect(send.mock.calls[1][1]).toContain('Choose color?');
    expect(send.mock.calls[1][3]![0].callback_data).not.toEqual(
      send.mock.calls[0][3]![0].callback_data,
    );
    expect(send.mock.calls[2][1]).toContain(tr.status);
    await b.handle({
      update_id: 81,
      callback_query: {
        from: user,
        id: 'cb',
        message: { ...message, from: bot, message_id: 101 },
        data: send.mock.calls[0][3]![0].callback_data,
      },
    });
    expect(rpc.request).not.toHaveBeenCalled();
    await b.tick();
    expect(send).toHaveBeenCalledTimes(3);
  } finally {
    time.mockRestore();
  }
});
