import { describe, it, expect, vi } from 'vitest';
import {
  captureTask,
  confirmInterruption,
  syncInterruptedCommands,
  recoverTask,
  checkpointSchema,
} from '../../codex/desktop/recovery';
import { DesktopTask } from '../../codex/desktop/tasks';
import { nextAccount, criticalPeriod, samePeriod } from '../../codex/desktop/decision';
import type { CodexAccountRecord } from '../../codex/types';
import { preferenceKey } from '../../codex/accountPreferences';

const scope = { instance: '1/2/3', workspace: 'w', account: 'a' };
function fixture() {
  const thread = { id: 't', cwd: '/private/project', status: { type: 'active' as const } };
  const turn = {
    id: 'a',
    items: [{ id: 'i', type: 'userMessage', text: 'SECRET' }],
    status: 'inProgress' as const,
  };
  const task = new DesktopTask(scope, { ...thread, turns: [turn] });
  const state = {
    mode: 'active',
    goal: '' as string,
    turn: 'inProgress',
    id: 'a',
    cwd: thread.cwd,
    items: turn.items,
    requests: [] as string[],
    natural: false,
    offline: false,
  };
  const request = vi.fn(async (method: string) => {
    if (state.offline) throw Error('offline');
    if (method === 'thread/read')
      return { thread: { ...thread, cwd: state.cwd, status: { type: state.mode } } };
    if (method === 'thread/turns/list')
      return { data: [{ id: state.id, items: state.items, status: state.turn }] };
    if (method === 'thread/goal/get')
      return {
        goal: state.goal ? { status: state.goal, createdAt: 12, objective: 'SECRET' } : null,
      };
    state.requests.push(method);
    if (method === 'thread/resume') state.mode = 'idle';
    if (method === 'thread/goal/set') state.goal = 'active';
    if (state.natural) {
      state.id = 'another';
      state.turn = 'completed';
      state.goal = '';
    }
    return { turn: { id: 'new' } };
  });
  return { rpc: { request }, state, task };
}
const wait = async () => {};
const valid = () => true;
describe('desktop task recovery', () => {
  it('persists only identifiers and safe state, never the project path or prompt', async () => {
    const { rpc, task, state } = fixture();
    state.goal = 'active';
    const record = await captureTask(rpc, task);
    expect(record).toMatchObject({ safe: true, goalStatus: 'active', step: 'i', waiting: false });
    expect(JSON.stringify(checkpointSchema.parse(record))).not.toMatch(/SECRET|private/);
  });
  it.each(['blocked', 'paused', 'complete', 'budgetLimited', 'usageLimited'])(
    'never resumes a previously %s goal',
    async (goal) => {
      const { rpc, task, state } = fixture();
      state.goal = goal;
      const record = await captureTask(rpc, task);
      await recoverTask(rpc, record, valid, vi.fn(), wait);
      expect(state.requests).toEqual([]);
    },
  );
  it.each(['commandExecution', 'fileChange', 'mcpToolCall', 'dynamicToolCall', 'unknown'])(
    'does not replay %s',
    async (type) => {
      const { rpc, task, state } = fixture();
      const record = await captureTask(rpc, task);
      state.items[0].type = type;
      state.turn = 'interrupted';
      state.mode = 'idle';
      expect(await confirmInterruption(rpc, record)).toBe(false);
      await recoverTask(rpc, record, valid, vi.fn(), wait);
      expect(state.requests).toEqual([]);
    },
  );
  it.each(['fileChange', 'mcpToolCall', 'dynamicToolCall'])(
    'rechecks a finished %s without repeating the operation',
    async (type) => {
      const { rpc, task, state } = fixture();
      const apply = (id: string, status: string) =>
        task.apply({
          method: status === 'inProgress' ? 'item/started' : 'item/completed',
          params: { threadId: 't', turnId: 'a', item: { type, id, status } },
        });
      apply('one', 'inProgress');
      apply('two', 'inProgress');
      apply('one', 'completed');
      expect(task.unsafe).toBe(true);
      apply('two', 'failed');
      expect(task.unsafe).toBe(false);
      Object.assign(state.items[0], { type, id: 'two', status: 'failed' });
      const record = await captureTask(rpc, task);
      expect(record.safe).toBe(true);
      state.turn = 'interrupted';
      state.mode = 'idle';
      expect(await confirmInterruption(rpc, record)).toBe(true);
      await recoverTask(rpc, record, valid, () => {}, wait);
      expect(state.requests).toEqual(['turn/start']);
    },
  );
  it.each(['inProgress', 'failed', 'interrupted', 'completed'])(
    'resumes an interrupted turn with a %s command through one agent follow-up',
    async (status) => {
      const { rpc, task, state } = fixture();
      const command = {
        type: 'commandExecution',
        id: 'command',
        status: 'inProgress',
        command: 'private-command',
      };
      Object.assign(state.items[0], command);
      task.apply({ method: 'item/started', params: { threadId: 't', turnId: 'a', item: command } });
      const record = await captureTask(rpc, task);
      expect(record.safe).toBe(true);
      expect(JSON.stringify(record)).not.toContain('private-command');
      state.turn = 'interrupted';
      state.mode = 'idle';
      Object.assign(state.items[0], { status });
      expect(await confirmInterruption(rpc, record)).toBe(true);
      expect(await recoverTask(rpc, record, valid, vi.fn(), wait)).toBe('sent');
      expect(state.requests).toEqual(['turn/start']);
      expect(rpc.request).toHaveBeenCalledWith(
        'turn/start',
        expect.objectContaining({
          input: [],
          turnTrigger: 'resume_interrupted_task',
        }),
      );
    },
  );
  it.each([true, false])(
    'matches late command history by the observed command ID (match %s)',
    async (match) => {
      const { rpc, task, state } = fixture();
      task.apply({
        method: 'item/started',
        params: {
          threadId: 't',
          turnId: 'a',
          item: { type: 'commandExecution', id: 'cmd', status: 'inProgress' },
        },
      });
      const record = await captureTask(rpc, task);
      state.turn = 'interrupted';
      state.mode = 'idle';
      expect(await confirmInterruption(rpc, record)).toBe(true);
      const late = {
        type: 'commandExecution',
        id: match ? 'cmd' : 'other',
        status: 'failed',
        text: '',
      };
      state.items.push(late);
      const result = await recoverTask(rpc, record, valid, vi.fn(), wait);
      expect(result).toBe(match ? 'sent' : 'review');
      expect(state.requests).toEqual(match ? ['turn/start'] : []);
    },
  );
  it('accepts a late command in the confirmed turn but never borrows it from another turn', async () => {
    const { rpc, task, state } = fixture();
    const record = await captureTask(rpc, task);
    const late = { type: 'commandExecution', id: 'late', status: 'failed', text: '' };
    task.apply({
      method: 'turn/completed',
      params: { threadId: 't', turn: { id: 'a', status: 'interrupted', items: [late] } },
    });
    state.mode = 'idle';
    state.turn = 'interrupted';
    expect(await confirmInterruption(rpc, record)).toBe(true);
    expect(syncInterruptedCommands(record, task)).toBe(true);
    task.apply({
      method: 'turn/started',
      params: { threadId: 't', turn: { id: 'other', status: 'inProgress' } },
    });
    expect(syncInterruptedCommands(record, task)).toBe(false);
    state.items.push(late);
    expect(await recoverTask(rpc, record, valid, vi.fn(), wait)).toBe('sent');
    expect(state.requests).toEqual(['turn/start']);
  });
  it('keeps the newest unanswered question and respects independent approval flags', async () => {
    const { rpc, task, state } = fixture();
    const question = { id: 'q', type: 'agentMessage', questions: [{}], text: '' };
    const apply = (item: (typeof state.items)[number]) => {
      state.items.push(item);
      task.apply({ method: 'item/completed', params: { threadId: 't', turnId: 'a', item } });
    };
    apply(question);
    apply({ id: 'r', type: 'reasoning', text: '' });
    expect((await captureTask(rpc, task)).waiting).toBe(true);
    apply({ id: 'u', type: 'userMessage', text: '' });
    expect(task.waiting).toBe(false);
    expect((await captureTask(rpc, task)).waiting).toBe(false);
    task.status = { type: 'active', activeFlags: ['waitingOnApproval'] };
    expect((await captureTask(rpc, task)).waiting).toBe(true);
    task.status = { type: 'active' };
    apply({ ...question, id: 'q2' });
    expect((await captureTask(rpc, task)).waiting).toBe(true);
  });
  it('retains the block on unknown steps and unfinished tools', async () => {
    for (const [type, status] of [
      ['unknown', 'completed'],
      ['imageGeneration', 'inProgress'],
      ['collabAgentToolCall', 'inProgress'],
      ['fileChange', 'inProgress'],
    ]) {
      const { rpc, task, state } = fixture();
      Object.assign(state.items[0], { type, status });
      expect((await captureTask(rpc, task)).safe).toBe(false);
    }
  });
  it('blocks pending approval, even without status flags', async () => {
    const { rpc, task, state } = fixture();
    task.apply({
      method: 'item/commandExecution/requestApproval',
      id: 0,
      params: { turnId: 'a', threadId: 't', itemId: 'i' },
    });
    const record = await captureTask(rpc, task);
    expect(record.waiting).toBe(true);
    await recoverTask(rpc, record, valid, vi.fn(), wait);
    expect(state.requests).toEqual([]);
  });
  it('will not treat a missing live history as safe unless the turn was observed from its start', async () => {
    const { rpc, task, state } = fixture();
    state.items = [];
    expect((await captureTask(rpc, task)).safe).toBe(false);
    task.apply({
      method: 'turn/started',
      params: { threadId: 't', turn: { id: 'a', status: 'inProgress' } },
    });
    expect((await captureTask(rpc, task)).safe).toBe(true);
    task.apply({
      method: 'item/started',
      params: { threadId: 't', turnId: 'a', item: { type: 'fileChange', id: 'e' } },
    });
    expect((await captureTask(rpc, task)).safe).toBe(false);
  });
  it.each([true, false])(
    'checks natural continuation before sending one follow-up (goal %s)',
    async (goal) => {
      const { rpc, task, state } = fixture();
      if (goal) state.goal = 'active';
      const record = await captureTask(rpc, task);
      state.mode = 'notLoaded';
      state.turn = 'interrupted';
      if (goal) state.goal = 'paused';
      const stages: string[] = [];
      await recoverTask(rpc, record, valid, () => stages.push(record.stage), wait);
      expect(state.requests).toEqual(
        goal ? ['thread/resume', 'thread/goal/set', 'turn/start'] : ['thread/resume', 'turn/start'],
      );
      expect(stages.at(-1)).toBe('sent');
      await recoverTask(rpc, record, valid, vi.fn(), wait);
      expect(state.requests.filter((m) => m === 'turn/start')).toHaveLength(1);
    },
  );
  it('observes an automatic goal continuation and avoids a second turn', async () => {
    const { rpc, task, state } = fixture();
    state.goal = 'active';
    const record = await captureTask(rpc, task);
    state.mode = 'notLoaded';
    state.turn = 'interrupted';
    state.natural = true;
    expect(await recoverTask(rpc, record, valid, vi.fn(), wait)).toBe('natural');
    expect(state.requests).toEqual(['thread/resume']);
  });
  it('never sends after a lost identity, changed project, or failed journal write', async () => {
    for (const changed of ['identity', 'project', 'storage', 'offline']) {
      const { rpc, task, state } = fixture();
      const record = await captureTask(rpc, task);
      state.turn = 'interrupted';
      state.mode = 'idle';
      if (changed === 'project') state.cwd = '/other';
      if (changed === 'offline') state.offline = true;
      const action = recoverTask(
        rpc,
        record,
        () => changed !== 'identity',
        () => {
          if (changed === 'storage') throw Error('disk');
        },
        wait,
      );
      if (['storage', 'offline'].includes(changed)) await expect(action).rejects.toThrow();
      else expect(await action).toBe('review');
      expect(state.requests).toEqual([]);
    }
  });
});
it('ranks eligible accounts across teams without project or account selection', () => {
  const account = (id: string, isActive: boolean) =>
    ({
      id,
      isActive,
      accountId: id,
      workspace: { id, title: 'Personal', role: null, isDefault: true },
      snapshot: {
        session: { state: 'ready', planType: 'plus' },
        lastUpdatedAt: 1,
        quota: {
          limitId: 'codex',
          primary: { usedPercent: 20, windowDurationMins: 300, resetsAt: 300 },
          secondary: { usedPercent: 20, windowDurationMins: 10080, resetsAt: 1000 },
        },
      },
    }) as CodexAccountRecord;
  const a = account('a', true),
    b = account('b', false);
  const archived = new Set<string>();
  const duplicate = { ...account('duplicate', false), accountId: a.accountId };
  expect(nextAccount(archived, [a, duplicate], 100)).toBeNull();
  const pick = () => nextAccount(archived, [a, b], 100);
  expect(pick()?.account.id).toBe('b');
  b.snapshot!.session.planType = 'team';
  b.workspace!.title = 'Another team';
  expect(pick()?.account.id).toBe('b');
  a.snapshot!.session.planType = 'team';
  expect(pick()?.account.id).toBe('b');
  archived.add(preferenceKey(b));
  expect(pick()).toBeNull();
  archived.clear();
  b.snapshot!.quota!.primary!.usedPercent = 90;
  expect(pick()).toBeNull();
  expect(criticalPeriod({ ...a.snapshot!, quota: a.snapshot!.quota! }, 100)).toBeNull();
  a.snapshot!.quota!.primary!.usedPercent = 95;
  expect(criticalPeriod({ ...a.snapshot!, quota: a.snapshot!.quota! }, 100)).toEqual([
    'codex',
    300,
    300,
  ]);
  expect(criticalPeriod({ ...a.snapshot!, quota: a.snapshot!.quota! }, 301)).toBeNull();
  a.snapshot!.quota!.primary!.usedPercent = 5;
  a.snapshot!.quota!.secondary!.usedPercent = 100;
  expect(criticalPeriod({ ...a.snapshot!, quota: a.snapshot!.quota! }, 100)).toEqual([
    'codex',
    10080,
    1000,
  ]);
});

it('accepts at most a one-second reset drift within a confirmed critical window', () => {
  expect(samePeriod(['codex', 300, 3000], ['codex', 300, 4000])).toBe(true);
  expect(samePeriod(['codex', 300, 3000], ['codex', 300, 4001])).toBe(false);
  expect(samePeriod(['codex', 300, 3000], ['codex', 10080, 3000])).toBe(false);
  expect(samePeriod(['codex', 300, 3000], null)).toBe(false);
});
