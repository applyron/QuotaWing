import { version } from '../../../package.json';
import WebSocket from 'ws';
import { z } from 'zod';
import { rememberTitle, DesktopTask, threadSchema, type Scope } from './tasks';

const account = z.object({
  userId: z.string().min(1),
  account: z.object({ type: z.literal('chatgpt') }),
});
const limits = z.object({ accountId: z.string().min(1) });
const loaded = z.object({ data: z.array(z.string().min(1)), nextCursor: z.string().nullish() });
const read = z.object({ thread: threadSchema });
const resumed = read.extend({
  initialTurnsPage: z.object({ data: threadSchema.shape.turns.unwrap().max(1) }),
});
const envelope = z.object({
  method: z.string().optional(),
  id: z.union([z.string(), z.number()]).optional(),
  params: z.record(z.string(), z.unknown()).optional(),
  result: z.unknown().optional(),
  error: z.unknown().optional(),
});
type Message = z.infer<typeof envelope>;
export interface Rpc {
  request(method: string, params?: Record<string, unknown>): Promise<unknown>;
}
export class DesktopConnection implements Rpc {
  private sequence = 0;
  private pending = new Map<number, (value?: Message) => void>();
  private socket: WebSocket;
  private timer?: NodeJS.Timeout;
  private closed = false;
  constructor(
    address: string,
    private readonly notify: (event: Message) => void,
    private readonly disconnected: () => void,
    token?: string,
  ) {
    const ws = (this.socket = new WebSocket(token ? address : 'ws+unix://' + address + ':/', {
      handshakeTimeout: 4000,
      perMessageDeflate: false,
      headers: token ? { Authorization: 'Bearer ' + token } : undefined,
    }));
    ws.on('error', () => this.close());
    ws.on('close', () => this.close());
    ws.on('message', (bytes) => {
      try {
        const m = envelope.parse(JSON.parse(bytes.toString()));
        if (m.method) this.notify(m);
        else if (typeof m.id === 'number') this.pending.get(m.id)?.(m);
      } catch {
        this.close();
      }
    });
  }
  async open(validate: () => Promise<boolean>) {
    const ws = this.socket;
    await new Promise<void>((ok, no) => {
      ws.once('open', ok);
      ws.once('close', () => no(Error('Disconnected')));
    });
    if (!(await validate())) throw Error('Endpoint changed');
    const reply = await this.request('initialize', {
      clientInfo: { name: 'quotawing', version },
      capabilities: { experimentalApi: true },
    });
    ws.send(JSON.stringify({ method: 'initialized' }));
    let alive = true;
    ws.on('pong', () => {
      alive = true;
    });
    this.timer = setInterval(() => {
      if (!alive) return this.close();
      alive = false;
      if (ws.readyState === WebSocket.OPEN) ws.ping();
    }, 15000);
    return z.object({ codexHome: z.string() }).parse(reply).codexHome;
  }
  request(method: string, params: Record<string, unknown> = {}) {
    return new Promise<unknown>((resolve, reject) => {
      if (this.closed || this.socket.readyState !== WebSocket.OPEN)
        return reject(Error('Disconnected'));
      const id = ++this.sequence;
      const timeout = setTimeout(() => this.pending.get(id)?.(), 10000);
      this.pending.set(id, (response) => {
        clearTimeout(timeout);
        this.pending.delete(id);
        if (response && !response.error) resolve(response.result);
        else reject(Error('Request unavailable'));
      });
      this.socket.send(JSON.stringify({ method, id, params }));
    });
  }
  respond(id: string | number, result: unknown) {
    if (this.closed || this.socket.readyState !== WebSocket.OPEN) throw Error('Disconnected');
    this.socket.send(JSON.stringify({ id, result }));
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.timer);
    this.socket.terminate();
    for (const finish of this.pending.values()) finish();
    this.disconnected();
  }
}

// ChatGPT user ID identifies the person, the quota response identifies the
// selected ChatGPT account/workspace. Never bind on display names or email.
export async function readScope(
  rpc: Rpc,
  instance: string,
  capture?: (result: unknown) => void,
): Promise<Scope | null> {
  const user = account.safeParse(await rpc.request('account/read', { refreshToken: false })).data;
  if (!user || !instance) return null;
  const result = await rpc.request('account/rateLimits/read');
  const quota = limits.safeParse(result).data;
  if (!quota) return null;
  capture?.(result);
  return { instance, account: user.userId, workspace: quota.accountId };
}

export class SessionIndex {
  readonly tasks = new Map<string, DesktopTask>();
  private early = new Map<string, Message[]>();
  private attaching = new Map<string, Message[]>();
  private closed = false;
  complete = false;
  constructor(
    private rpc: Rpc,
    readonly scope: Scope,
  ) {}
  close() {
    this.closed = true;
    for (const task of this.tasks.values()) task.invalidate();
    this.tasks.clear();
    this.attaching.clear();
    this.early.clear();
  }
  notify(event: Message) {
    const id = event.params?.threadId;
    if (typeof id !== 'string' || this.closed) return;
    if (event.method === 'thread/name/updated') {
      const task = this.tasks.get(id);
      if (task) rememberTitle(task, event.params?.threadName);
      return;
    }
    if (
      event.method === 'item/agentMessage/delta' ||
      event.method === 'item/commandExecution/outputDelta'
    ) {
      const task = this.tasks.get(id);
      if (task && task.turnId === event.params?.turnId) task.lastActivity = Date.now();
      return;
    }
    if (event.method === 'thread/closed' || event.method === 'thread/archived') {
      this.tasks.get(id)?.invalidate();
      this.tasks.delete(id);
      this.early.delete(id);
      this.attaching.delete(id);
      return;
    }
    if (
      !event.method ||
      (![
        'turn/started',
        'turn/plan/updated',
        'turn/completed',
        'item/started',
        'item/fileChange/patchUpdated',
        'item/completed',
        'thread/status/changed',
        'thread/goal/updated',
        'thread/goal/cleared',
        'serverRequest/resolved',
      ].includes(event.method) &&
        event.id === undefined)
    )
      return;
    if (
      !this.tasks.has(id) &&
      !this.attaching.has(id) &&
      !this.early.has(id) &&
      (event.method === 'turn/started' || event.method === 'turn/completed')
    ) {
      if (this.early.size >= 128) throw Error('Too many pending threads');
      this.early.set(id, []);
    }
    const queued = this.attaching.get(id) ?? this.early.get(id);
    if (queued) {
      if (queued.length >= 256) throw Error('Too many pending changes');
      queued.push(event);
    } else this.tasks.get(id)?.apply(event);
  }
  async sync() {
    this.complete = false;
    const pending = new Map(this.early);
    const ids = new Set<string>();
    const cursors = new Set<string>();
    let cursor: string | undefined;
    do {
      const page = loaded.parse(
        await this.rpc.request('thread/loaded/list', { cursor, limit: 100 }),
      );
      for (const id of page.data) ids.add(id);
      cursor = page.nextCursor ?? undefined;
      if (cursor && cursors.has(cursor)) throw Error('Repeated cursor');
      if (cursor) cursors.add(cursor);
    } while (cursor && !this.closed);
    for (const [id, queue] of pending)
      if (!ids.has(id) && this.early.get(id) === queue) this.early.delete(id);
    for (const id of this.tasks.keys())
      if (!ids.has(id)) {
        this.tasks.get(id)?.invalidate();
        this.tasks.delete(id);
      }
    for (const threadId of ids) {
      if (this.closed) return;
      if (this.tasks.has(threadId)) {
        this.tasks.get(threadId)?.expire(Date.now());
        continue;
      }
      const events: Message[] = this.early.get(threadId) ?? [];
      this.early.delete(threadId);
      this.attaching.set(threadId, events);
      try {
        const before = read.parse(
          await this.rpc.request('thread/read', { threadId, includeTurns: false }),
        ).thread;
        if (
          before.id !== threadId ||
          before.status.type === 'notLoaded' ||
          !this.attaching.has(threadId)
        )
          continue;
        const { thread: after, initialTurnsPage } = resumed.parse(
          await this.rpc.request('thread/resume', {
            threadId,
            excludeTurns: true,
            initialTurnsPage: { limit: 1, sortDirection: 'desc', itemsView: 'full' },
          }),
        );
        if (after.id !== threadId || after.cwd !== before.cwd || after.status.type === 'notLoaded')
          continue;
        if (!this.attaching.has(threadId)) continue;
        const task = new DesktopTask(this.scope, { ...after, turns: initialTurnsPage.data });
        const saved = await this.rpc.request('thread/goal/get', { threadId }).catch(() => null);
        task.setGoal(
          z.object({ goal: z.object({ status: z.string() }) }).safeParse(saved).data?.goal.status,
        );
        if (this.closed || !this.attaching.has(threadId)) continue;
        for (const event of events) task.apply(event);
        this.tasks.set(threadId, task);
      } catch {
        // A closing thread may disappear between discovery and read. Never recreate it.
        this.tasks.delete(threadId);
      } finally {
        this.attaching.delete(threadId);
      }
    }
    this.complete = !this.closed && !this.early.size && this.tasks.size === ids.size;
  }
  summary() {
    let waiting = 0,
      active = 0;
    for (const task of this.tasks.values()) {
      task.expire(Date.now());
      if (task.waiting) waiting++;
      if (task.status.type === 'active') active++;
    }
    return { loaded: this.tasks.size, waiting, active };
  }
}
