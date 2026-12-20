import { describe, it, expect, vi } from 'vitest';
import { DesktopTask } from '../../codex/desktop/tasks';
import { readScope, SessionIndex, type Rpc } from '../../codex/desktop/session';

const scope = { instance: 'one', account: 'person', workspace: 'work' };
const thread = (id = 'a') => ({
  id,
  cwd: '/project/' + id,
  status: { type: 'active' as const },
  turns: [{ id: 'turn', status: 'inProgress' as const }],
});
const approval = (threadId = 'a', method = 'item/commandExecution/requestApproval') => ({
  method,
  id: 0,
  params: { threadId, turnId: 'turn', itemId: 'item' },
});
const resolved = { method: 'serverRequest/resolved', params: { threadId: 'a', requestId: 0 } };

describe('desktop task identity', () => {
  it('projects only the project name and observed stage, including simultaneous requests', () => {
    const a = new DesktopTask(scope, { ...thread(), cwd: 'C:\\private\\project-a' });
    expect(a.summary()).toEqual({ project: 'project-a', phase: 'running' });
    a.apply(approval());
    expect(a.summary().phase).toBe('approval');
    a.apply({ ...approval('a', 'item/tool/requestUserInput'), id: 1 });
    expect(a.summary().phase).toBe('both');
    a.apply(resolved);
    expect(a.summary().phase).toBe('question');
    a.apply({
      method: 'turn/completed',
      params: { threadId: 'a', turn: { id: 'turn', status: 'interrupted' } },
    });
    a.apply({
      method: 'thread/status/changed',
      params: { threadId: 'a', status: { type: 'idle' } },
    });
    expect(a.summary().phase).toBe('paused');
  });
  it('counts only reported plan steps from this turn and never forwards step text', () => {
    const task = new DesktopTask(scope, thread());
    const update = (turnId: string) =>
      task.apply({
        method: 'turn/plan/updated',
        params: {
          threadId: 'a',
          turnId,
          plan: [
            { step: 'private', status: 'completed' },
            { step: 'private', status: 'inProgress' },
          ],
        },
      });
    update('old');
    expect(task.summary().progress).toBeUndefined();
    update('turn');
    expect(task.summary()).toEqual({
      project: 'a',
      phase: 'running',
      progress: { done: 1, total: 2 },
    });
    task.apply({
      method: 'turn/started',
      params: { threadId: 'a', turn: { id: 'new', status: 'inProgress' } },
    });
    expect(task.summary().progress).toBeUndefined();
  });
  it('requires both ChatGPT person and workspace and ignores email as an identity', async () => {
    const request = vi
      .fn()
      .mockResolvedValueOnce({ account: { type: 'chatgpt', email: 'empty@example.invalid' } });
    expect(await readScope({ request }, 'one')).toBeNull();
    expect(request).toHaveBeenCalledTimes(1);
    request
      .mockResolvedValueOnce({ account: { type: 'chatgpt' }, userId: 'person' })
      .mockResolvedValueOnce({ accountId: 'work' });
    expect(await readScope({ request }, 'one')).toEqual(scope);
    request
      .mockResolvedValueOnce({ account: { type: 'chatgpt' }, userId: 'person' })
      .mockResolvedValueOnce({});
    expect(await readScope({ request }, 'one')).toBeNull();
  });
  it.each([
    ['item/commandExecution/requestApproval', 'command'],
    ['item/fileChange/requestApproval', 'file'],
    ['item/permissions/requestApproval', 'permission'],
    ['item/tool/requestUserInput', 'input'],
  ])('binds %s to one original request', (method, kind) => {
    const a = new DesktopTask(scope, thread());
    const e = approval('a', method);
    a.apply(e);
    const ticket = a.pending.get(0)!;
    expect(ticket.kind).toBe(kind);
    a.apply(e);
    expect(a.canReply(ticket, scope, 1)).toBe(true);
    for (const k of ['account', 'workspace', 'instance'])
      expect(a.canReply(ticket, { ...scope, [k]: 'other' }, 1)).toBe(false);
    a.apply(resolved);
    a.apply(e);
    expect(a.waiting).toBe(false);
    expect(a.canReply(ticket, scope, 1)).toBe(false);
  });
  it('rejects conflicting request IDs, wrong turns and stale requests', () => {
    const a = new DesktopTask(scope, thread());
    const e = approval();
    a.apply({ ...e, params: { ...e.params, turnId: 'other' } });
    expect(a.waiting).toBe(false);
    a.apply(e);
    const ticket = a.pending.get(0)!;
    a.apply({ ...e, params: { ...e.params, itemId: 'another' } });
    expect(a.canReply(ticket, scope, 0)).toBe(false);
  });
  it('keeps a goal separate from a completed turn and detects an async question without flags', () => {
    const a = new DesktopTask(scope, thread());
    a.setGoal('paused');
    a.apply({
      method: 'item/completed',
      params: {
        threadId: 'a',
        turnId: 'turn',
        item: { type: 'agentMessage', id: 'q', questions: [{ title: 'secret' }] },
      },
    });
    a.apply({
      method: 'turn/completed',
      params: { threadId: 'a', turn: { id: 'turn', status: 'completed' } },
    });
    a.apply({
      method: 'thread/status/changed',
      params: { threadId: 'a', status: { type: 'idle' } },
    });
    expect(a.waiting).toBe(true);
    expect(a.operation).toBe('completed');
    expect(a.goal).toBe('paused');
    expect(JSON.stringify(a)).not.toContain('secret');
    a.apply({
      method: 'turn/started',
      params: {
        threadId: 'a',
        turn: { id: 'next', status: 'inProgress', items: [{ type: 'userMessage' }] },
      },
    });
    expect(a.outcome).toBe('answered');
    expect(a.waiting).toBe(false);
  });
  it('separates timeout, interruption and failure', () => {
    const a = new DesktopTask(scope, thread());
    const e = approval('a', 'item/tool/requestUserInput');
    a.apply({ ...e, params: { ...e.params, autoResolutionMs: 50 } }, 100);
    expect(a.canReply(a.pending.get(0)!, scope, 150)).toBe(false);
    expect(a.outcome).toBe('expired');
    a.apply({ ...e, id: 1 });
    a.apply({
      method: 'turn/completed',
      params: { threadId: 'a', turn: { id: 'turn', status: 'interrupted' } },
    });
    expect(a.outcome).toBe('interrupted');
    a.apply({
      method: 'turn/started',
      params: { threadId: 'a', turn: { id: 'new', status: 'inProgress' } },
    });
    a.apply({
      method: 'turn/completed',
      params: { threadId: 'a', turn: { id: 'new', status: 'failed' } },
    });
    expect(a.operation).toBe('failed');
    expect(a.waiting).toBe(false);
  });
  it('reconciles two projects, queued replay, closure, mismatched paths and reconnects', async () => {
    let index: SessionIndex;
    const rpc: Rpc = {
      async request(method, params) {
        const id = String(params?.threadId);
        if (method === 'thread/loaded/list')
          return params?.cursor
            ? { data: ['b', 'wrong', 'gone'] }
            : { data: ['a'], nextCursor: 'next' };
        if (method === 'thread/read') {
          expect(params?.includeTurns).toBe(false);
          return { thread: thread(id) };
        }
        if (method === 'thread/resume') {
          expect(params?.initialTurnsPage).toMatchObject({ limit: 1, sortDirection: 'desc' });
          index.notify(approval(id));
          if (id === 'gone') index.notify({ method: 'thread/closed', params: { threadId: id } });
          const t = thread(id);
          return {
            thread: { ...t, cwd: id === 'wrong' ? '/other' : t.cwd },
            initialTurnsPage: { data: t.turns },
          };
        }
        if (method === 'thread/goal/get') return { goal: { status: 'active' } };
        throw Error();
      },
    };
    index = new SessionIndex(rpc, scope);
    await index.sync();
    expect(index.summary()).toEqual({ loaded: 2, active: 2, waiting: 2 });
    const a = index.tasks.get('a')!,
      b = index.tasks.get('b')!;
    const ticket = b.pending.get(0)!;
    expect(a.canReply(ticket, scope, 0)).toBe(false);
    index.notify(resolved);
    expect(index.summary().waiting).toBe(1);
    expect(b.canReply(ticket, scope, 0)).toBe(true);
    index.close();
    expect(b.canReply(ticket, scope, 0)).toBe(false);
    index = new SessionIndex(rpc, scope);
    await index.sync();
    expect(index.tasks.get('b')!.canReply(ticket, scope, 0)).toBe(false);
    index.notify({ method: 'thread/closed', params: { threadId: 'a' } });
    expect(index.summary().loaded).toBe(1);
  });
});
