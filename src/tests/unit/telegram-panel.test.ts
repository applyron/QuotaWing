import { it, expect, vi, afterEach } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import { BotApi, update, type Update } from '../../telegram/api';
import { Panel } from '../../telegram/panel';
import { history } from '../../telegram/conversations';
import {
  listFiles,
  createProject,
  projectFile,
  receiveFile,
  capture,
} from '../../telegram/transfers';
import type { Message } from '../../telegram/format';
import { tr } from '../../telegram/text';
import { initialTelegram } from '../../types/telegram';
import { Reports, tracking, watched } from '../../telegram/reports';
import { DesktopTask } from '../../codex/desktop/tasks';
import { fingerprint } from '../../codex/desktop/recovery';
import type { sharedDesktop } from '../../codex/desktop/service';

const picture = vi.hoisted(() => vi.fn());
vi.mock('electron', () => ({
  desktopCapturer: { getSources: picture },
  screen: { getPrimaryDisplay: () => ({ id: 8 }) },
}));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
const scope = { instance: 'desktop', workspace: 'w', account: 'a' };
const task = (id: string) =>
  new DesktopTask(scope, {
    id,
    cwd: '/projects/' + id,
    name: 'Chat ' + id,
    status: { type: 'active' },
    turns: [{ id: 'turn', status: 'inProgress' }],
  });
function fixture() {
  const t = task('sample');
  let last = 0;
  const project = t.cwd;
  const msg = new Map<number, Message>();
  const api = new BotApi('test');
  const edit = vi.spyOn(api, 'editMessage').mockImplementation(async (_owner, id, m) => {
    msg.set(id, m);
  });
  const request = vi.fn(async (method: string) => {
    if (method === 'thread/list')
      return { data: [{ cwd: project, id: t.threadId, name: 'Example', status: t.status }] };
    if (method === 'thread/read')
      return { thread: { cwd: project, id: t.threadId, name: 'Example', status: t.status } };
    if (method === 'thread/turns/list')
      return {
        data: [
          {
            id: t.turnId,
            status: t.operation,
            items: [{ type: 'agentMessage', text: 'Last update' }],
          },
        ],
      };
    if (method === 'thread/goal/get') return { goal: null };
    if (method === 'thread/start')
      return { thread: { id: 'new', cwd: project, status: { type: 'idle' } } };
    if (method === 'turn/start') return { turn: { id: 'turn-new' } };
    if (method === 'turn/steer') return { turnId: t.turnId };
    throw Error('Unexpected RPC');
  });
  const link = {
    index: { tasks: new Map([[t.threadId, t]]), scope },
    rpc: { request },
  } as unknown as NonNullable<ReturnType<typeof sharedDesktop.connection>>;
  const ctx = {
    api,
    owner: 20,
    bot: 30,
    words: () => tr,
    save: vi.fn(),
    mark: vi.fn(),
    follow: vi.fn(),
    unfollow: vi.fn(),
    prefs: { ...initialTelegram, events: [...initialTelegram.events], status: true, details: true },
    tracking: tracking.parse({}),
    send: async (m: Message) => {
      msg.set(++last, m);
      return last;
    },
    write: async (_index: unknown, run: (valid: () => boolean) => Promise<void>) => {
      await run(() => true);
      return true;
    },
  };
  const panel = new Panel(ctx);
  const call = (u: Update, cmd?: 'panel' | 'projeler' | 'rapor') =>
    panel.handle(u, link, 'a', () => true, cmd);
  const from = { id: 20, is_bot: false },
    chat = { type: 'private', id: 20 };
  const target = (id: number) => ({ message_id: id, from: { id: 30, is_bot: true }, chat });
  const show = (cmd: 'panel' | 'projeler' | 'rapor' = 'panel') => call({ update_id: 1 }, cmd);
  const current = () => msg.get(last)!;
  const key = (label: string) =>
    current().buttons!.find((b) => b.text.includes(label))!.callback_data;
  const tap = (label: string, data = key(label), id = last) =>
    call({ update_id: 1, callback_query: { id: 'click', data, from, message: target(id) } });
  const reply = (text: string, id = last) =>
    call({
      update_id: 1,
      message: {
        message_id: 90,
        chat,
        from,
        text,
        date: Math.floor(Date.now() / 1000),
        reply_to_message: target(id),
      },
    });
  return { ctx, project, t, edit, msg, current, show, key, tap, reply, request, link };
}
it('edits only the navigation card and routes a reply to the selected project exactly once', async () => {
  const f = fixture();
  await f.show();
  expect(f.current().text).toContain('1 proje · 1 konuşma');
  expect(f.current().text).toContain('Chat sample');
  expect(f.current().buttons?.some((b) => b.text.includes('Ekran'))).toBe(false);
  await f.tap('Projeler');
  await f.tap('sample');
  await f.tap('Takip et');
  expect(watched(f.ctx.tracking, f.project)).toBe(true);
  expect(f.msg.size).toBe(1);
  await f.tap('Yeni konuşma');
  expect(f.current().forceReply).toBe(true);
  await f.reply('/menu');
  expect(f.ctx.follow).not.toHaveBeenCalled();
  await f.reply('start');
  await f.reply('duplicate', 2);
  expect(f.ctx.follow).toHaveBeenCalledOnce();
  expect(f.ctx.follow).toHaveBeenCalledWith(
    expect.objectContaining({ cwd: f.project }),
    'turn-new',
    90,
    'a',
  );
  expect(f.current().text).toContain(tr.stale);
});
it('shows activity without leaking identifiers in callback data and refuses a changed turn', async () => {
  const f = fixture();
  await f.show('projeler');
  await f.tap('sample');
  await f.tap('Example');
  await f.tap('Mesajlar');
  expect(f.current().text).toContain('Last update');
  await f.tap('Konuşmaya dön');
  await f.tap('Mesaj gönder');
  f.t.turnId = 'other';
  await f.reply('wrong turn');
  expect(f.ctx.follow).not.toHaveBeenCalled();
  expect(f.current().text).toContain(tr.check);
  expect(f.request.mock.calls.flat()).not.toContain('turn/steer');
});
it('rejects swapped, expired and reused buttons, and saves the report preset only after confirmation', async () => {
  vi.useFakeTimers();
  const f = fixture();
  await f.show('rapor');
  const setup = f.key('Uzaktan');
  expect(setup).toMatch(/^qp\.[0-9a-f]+$/);
  await f.tap('', setup, 99);
  expect(f.current().text).toBe(tr.stale);
  await f.tap('', setup, 1);
  expect(f.ctx.save).not.toHaveBeenCalled();
  const confirm = f.msg.get(1)!.buttons![0].callback_data;
  await f.tap('', confirm, 1);
  expect(f.ctx.tracking).toMatchObject({ interval: 60, stall: 30 });
  expect(f.ctx.prefs.events).toHaveLength(8);
  await f.tap('', confirm, 1);
  expect(f.ctx.save).toHaveBeenCalledOnce();
  await f.show('rapor');
  vi.advanceTimersByTime(301000);
  await f.tap('Bildirimleri yönet');
  expect(f.current().text).toBe(tr.stale);
});
it('reports only selected projects, suppresses idle and waiting tasks and rearms on actual progress', async () => {
  const a = task('a'),
    b = task('b');
  const config = tracking.parse({ projects: [fingerprint(a.cwd)], interval: 60, stall: 15 });
  const reports = new Reports(config),
    send = vi.fn(async (_text: string) => {}),
    save = vi.fn();
  const now = a.lastActivity + 900001;
  const tick = (time: number) => reports.tick([a, b], tr, save, send, time);
  await tick(now);
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[0][0]).toContain('15 dakikadır');
  expect(send.mock.calls.flat().join('')).not.toContain('Chat b');
  await tick(now + 1000);
  expect(send).toHaveBeenCalledTimes(2);
  a.apply(
    {
      method: 'item/started',
      params: { threadId: 'a', turnId: 'turn', item: { type: 'commandExecution', id: 'c' } },
    },
    now + 2000,
  );
  await tick(now + 903000);
  expect(send).toHaveBeenCalledTimes(3);
  a.status = { type: 'active', activeFlags: ['waitingOnApproval'] };
  a.lastActivity++;
  await tick(now + 904000);
  expect(send).toHaveBeenCalledTimes(3);
  expect(JSON.stringify(config)).not.toContain('/projects');
});
it('shows only supported public history and masks common credentials', async () => {
  const rpc = {
    request: async (method: string) =>
      method === 'thread/read'
        ? { thread: { cwd: '/project', id: 'x', status: { type: 'idle' } } }
        : {
            data: [
              {
                items: [
                  { type: 'userMessage', content: [{ type: 'text', text: 'hello' }] },
                  { type: 'agentMessage', text: 'OK' },
                  { type: 'reasoning', text: 'private' },
                  {
                    type: 'commandExecution',
                    command: 'test',
                    status: 'completed',
                    aggregatedOutput: 'token=hidden',
                  },
                ],
              },
            ],
            nextCursor: 'next',
          },
  };
  const result = await history(rpc, { id: 'x', cwd: '/project' });
  expect(result.cursor).toBe('next');
  expect(result.text).toContain('hello');
  expect(result.text).toContain('test');
  expect(result.text).not.toMatch(/private|hidden/);
});
it('confines files to selected subprojects and never overwrites uploaded names', async () => {
  const top = await fs.mkdtemp(path.join(process.env.QUOTAWING_TEST_HOME!, 'projects-'));
  const cwd = await createProject(top, 'Project');
  await expect(createProject(top, '..')).rejects.toThrow();
  const upload = () => receiveFile(top, cwd, 'photo.png', Buffer.from('png'));
  const one = await upload(),
    two = await upload();
  expect(one).not.toBe(two);
  expect((await projectFile(top, cwd, one)).data.toString()).toBe('png');
  await fs.writeFile(path.join(cwd, '.env'), 'secret');
  await fs.symlink(path.join(cwd, '.env'), path.join(cwd, 'leak.txt'));
  await fs.link(path.join(cwd, '.env'), path.join(cwd, 'hard.txt'));
  for (const file of ['.env', 'leak.txt', 'hard.txt', '../file', '/tmp/x'])
    await expect(projectFile(top, cwd, file)).rejects.toThrow();
  expect((await listFiles(top, cwd, '')).map((e) => e.name)).not.toContain('.env');
  expect((await listFiles(top, cwd, 'Telegram')).length).toBe(2);
  await expect(receiveFile(top, cwd, '../a.png', Buffer.from('x'))).rejects.toThrow();
});
it('downloads bounded Telegram files and sends protected multipart documents', async () => {
  const fetch = vi.fn(async (_url: string, _init: RequestInit) =>
    Response.json({ ok: true, result: { message_id: 4 } }),
  );
  vi.stubGlobal('fetch', fetch);
  const api = new BotApi('test');
  const message = update.parse({
    update_id: 3,
    message: {
      message_id: 1,
      chat: { type: 'private', id: 20 },
      date: 1,
      photo: [{ file_id: 'p', file_size: 3 }],
    },
  });
  fetch
    .mockResolvedValueOnce(
      Response.json({ ok: true, result: { file_size: 3, file_path: 'photos/a.jpg' } }),
    )
    .mockResolvedValueOnce(new Response('abc'));
  const file = await api.download(message.message!.photo![0].file_id);
  expect(file.toString()).toBe('abc');
  expect(await api.upload(20, 'a.jpg', file, false)).toBe(4);
  const body = fetch.mock.calls[2][1].body as FormData;
  expect(body.get('protect_content')).toBe('true');
  expect(body.get('chat_id')).toBe('20');
  fetch
    .mockResolvedValueOnce(
      Response.json({ ok: true, result: { file_size: 1, file_path: 'photos/a.jpg' } }),
    )
    .mockResolvedValueOnce(new Response('large'));
  await expect(api.download('x')).rejects.toThrow();
});
it('uses only the primary display and sends nothing until explicit confirmation', async () => {
  const image = { isEmpty: () => false, toPNG: () => Buffer.from('primary') };
  picture.mockResolvedValue([
    { display_id: '7', thumbnail: null },
    { display_id: '8', thumbnail: image },
  ]);
  expect((await capture()).toString()).toBe('primary');
  const f = fixture();
  f.ctx.prefs.screen = true;
  const upload = vi.spyOn(f.ctx.api, 'upload').mockResolvedValue(45);
  await f.show();
  await f.tap('Ekran görüntüsü');
  expect(upload).not.toHaveBeenCalled();
  await f.tap('Onayla');
  expect(upload).toHaveBeenCalledOnce();
});

function catalog() {
  const f = fixture();
  f.link.index.tasks.clear();
  const cwd = process.env.QUOTAWING_TEST_HOME!;
  const first = { id: 'one', name: 'First', roots: [{ path: cwd }] };
  const second = {
    id: 'two',
    name: 'Empty project',
    roots: [{ path: path.join(cwd, 'appdata') }, { path: cwd }],
  };
  const request = vi.fn(async (method: string, params?: Record<string, unknown>) => {
    if (method === 'project/list')
      return params?.cursor ? { data: [second] } : { data: [first], nextCursor: 'more' };
    if (method === 'project/read') return { project: second };
    if (method === 'thread/list')
      return {
        data: [
          {
            id: 'other',
            cwd,
            projectId: first.id,
            name: 'Other project chat',
            status: { type: 'idle' },
          },
        ],
      };
    if (method === 'thread/start')
      return { thread: { id: 'new', cwd, projectId: second.id, status: { type: 'idle' } } };
    if (method === 'turn/start') return { turn: { id: 'newturn' } };
    throw Error('Unexpected method');
  });
  f.link.rpc.request = request;
  async function select() {
    await f.show('projeler');
    await f.tap(tr.nextPage);
    await f.tap('Empty project');
    await f.tap('2. ');
    expect(f.current().text).toContain('Henüz konuşma yok');
    expect(f.current().buttons?.map((b) => b.text)).not.toContainEqual(
      expect.stringContaining('Other project'),
    );
    await f.tap('Klasör geçmişi');
    expect(f.current().buttons?.some((b) => b.text.includes('Other project chat'))).toBe(true);
    await f.tap('Projeye dön');
    await f.tap('Yeni konuşma');
    expect(f.current().text).toContain(cwd);
  }
  return { ...f, select, request, second, cwd };
}
it('starts a first turn in the chosen registered project and root without needing a loaded session', async () => {
  const f = catalog();
  await f.select();
  await f.reply('first instruction');
  expect(f.request).toHaveBeenCalledWith('thread/start', { cwd: f.cwd, projectId: 'two' });
  expect(f.request).toHaveBeenCalledWith(
    'turn/start',
    expect.objectContaining({
      threadId: 'new',
      input: [{ type: 'text', text: 'first instruction' }],
    }),
  );
  expect(f.ctx.follow).toHaveBeenCalledOnce();
});
it('rejects a project that lost the selected root while the user composed the reply', async () => {
  const f = catalog();
  await f.select();
  f.second.roots.pop();
  await f.reply('stale');
  expect(f.request.mock.calls.flat()).not.toContain('thread/start');
  expect(f.ctx.follow).not.toHaveBeenCalled();
});
it('does not send the first turn if Codex returns another project sharing the folder', async () => {
  const f = catalog();
  await f.select();
  f.request.mockResolvedValueOnce({ project: f.second }).mockResolvedValueOnce({
    thread: { id: 'new', cwd: f.cwd, projectId: 'one', status: { type: 'idle' } },
  });
  await f.reply('wrong project');
  expect(f.request.mock.calls.flat()).toContain('thread/start');
  expect(f.request.mock.calls.flat()).not.toContain('turn/start');
  expect(f.ctx.follow).not.toHaveBeenCalled();
});
