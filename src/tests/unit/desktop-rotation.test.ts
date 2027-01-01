import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { markUpdateInstallQuitIntent, resetQuitIntentForTesting } from '../../utils/quitIntent';
import { fingerprint } from '../../codex/desktop/recovery';
import { preferenceKey } from '../../codex/accountPreferences';
import { DesktopAutomation } from '../../codex/desktop/automation';
import { DesktopTask } from '../../codex/desktop/tasks';
import type { SharedDesktop } from '../../codex/desktop/service';
import { getCodexRecordIdentityKey } from '../../codex/codexIdentity';

const fixture = vi.hoisted(() => ({
  data: new Map<string, unknown>(),
  probe: vi.fn(),
  switch: vi.fn(),
  list: vi.fn(),
  stop: vi.fn(),
  inspect: vi.fn(),
  client: vi.fn(),
  active: vi.fn(),
  acquireSwitch: vi.fn(),
  interruptReply: vi.fn(),
  confirmation: vi.fn(),
  laterSwitch: vi.fn(),
}));
vi.mock('../../codex/codexStore/switchTransactionRepository', () => ({
  latestSwitchCompletedAfter: fixture.laterSwitch,
}));
vi.mock('../../codex/codexAuthOperationLock', () => ({
  runWithCodexAuthOperationLock: (run: () => unknown) => run(),
}));
vi.mock('../../codex/codexSwitchLock', () => ({
  runWithCodexSwitchLock: async (run: () => unknown) => {
    await fixture.acquireSwitch();
    return run();
  },
}));
vi.mock('../../codex/codexAdapter/localSettings', () => ({
  getLocalCodexSetting: (key: string) => fixture.data.get(key) ?? null,
  setLocalCodexSetting: (key: string, value: unknown) => fixture.data.set(key, value),
}));
vi.mock('../../codex/codexAccountStore', () => ({
  CodexAccountStore: {
    listAccounts: fixture.list,
    getActiveAccount: fixture.active,
    readAuthFile: (id: string) => ({ tokens: { account_id: id } }),
  },
}));
vi.mock('../../codex/service', () => ({ CodexService: { switchManagedAccount: fixture.switch } }));
vi.mock('../../codex/codexAdapter/status', () => ({
  probeRuntimeStatusFromAuthFile: fixture.probe,
}));
vi.mock('../../codex/codexAdapter/runtimeEnvironment', () => ({
  createGlobalCodexRuntimeEnvironment: () => ({}),
}));
vi.mock('../../codex/codexAdapter/accountIdentity', () => ({ getPreferredCodexEmail: vi.fn() }));
vi.mock('../../codex/codexAdapter/pendingActivation', () => ({
  readPendingCodexActivation: async () => null,
}));
vi.mock('../../codex/codexAdapter/processState', () => ({
  getExternalGlobalCodexRuntimeState: fixture.inspect,
}));
vi.mock('../../codex/desktop/managed', () => ({
  managedInstance: () => ({
    identity: () => true,
    client: fixture.client,
    exact: () => true,
    manual: () => '',
    freeze: () => () => {},
    stop: fixture.stop,
  }),
}));
vi.mock('../../codex/desktop/publishQuota', () => ({
  matchesActiveProfile: () => true,
  matchesDesktopAccount: (scope: { workspace: string }, record: { id: string }) =>
    scope.workspace === record.id,
}));
vi.mock('node:timers/promises', () => ({ setTimeout: async () => {} }));

const idle = { isBusy: false, blockers: [], inspectionFailed: false };
const draining = {
  isBusy: true,
  inspectionFailed: false,
  blockers: [
    { pid: 9, ppid: 1, kind: 'global', command: 'node desktopRelay.cjs codex app-server' },
  ],
};

beforeEach(() => {
  vi.resetAllMocks();
  fixture.data.clear();
  fixture.inspect.mockResolvedValue(idle);
});
afterEach(resetQuitIntentForTesting);

function scenario() {
  const now = Date.now();
  const row = (id: string, usedPercent: number) => ({
    id,
    accountId: id,
    isActive: id === 'a',
    workspace: { id, title: id, role: null, isDefault: false },
    snapshot: {
      lastUpdatedAt: now,
      session: { state: 'ready', planType: 'team' },
      quota: {
        limitId: 'codex',
        ordinaryUsageAllowed: true,
        primary: { windowDurationMins: 300, usedPercent, resetsAt: now + 100000 },
        secondary: { windowDurationMins: 10080, usedPercent: 10, resetsAt: now + 900000 },
      },
    },
  });
  const rows = [row('a', 94), row('stale', 2), row('b', 24)];
  fixture.list.mockResolvedValue(rows);
  fixture.probe
    .mockReset()
    .mockRejectedValueOnce(Error('expired'))
    .mockResolvedValue({
      status: { ...rows[2].snapshot, liveAccountIdentityKey: getCodexRecordIdentityKey(rows[2]) },
    });
  fixture.switch.mockResolvedValue({ code: 'completed' });
  fixture.active.mockResolvedValue({ ...rows[2], isActive: true });
  const scope = { account: 'user', workspace: 'a', instance: '10/11/12' };
  const unanswered = new Set<string>();
  const history = (id: string) =>
    id === 'one'
      ? [
          { type: 'agentMessage', id: 'question', questions: [{}] },
          ...(unanswered.has(id) ? [] : [{ type: 'userMessage', id: 'answer' }]),
          { type: 'webSearch', id: 'search' },
        ]
      : [
          { type: 'imageView', id: 'view' },
          { type: 'fileChange', id: 'patch', status: 'completed' },
        ];
  const tasks = new Map(
    ['one', 'two'].map((id) => [
      id,
      new DesktopTask(scope, {
        id,
        cwd: '/projects/' + id,
        status: { type: 'active' },
        turns: [
          {
            id: 'turn-' + id,
            status: 'inProgress',
            items: [
              ...history(id),
              { id: 'cmd-' + id, type: 'commandExecution', status: 'inProgress' },
            ],
          },
        ],
      }),
    ]),
  );
  const starts: Record<string, string>[] = [];
  const lateCommands = new Map<string, string>();
  function connection(index: number, reopened = false) {
    const account = rows[index];
    return {
      install: { launcher: 'chat' },
      sample: account.snapshot,
      index: {
        complete: true,
        scope: {
          ...scope,
          instance: reopened ? '20/21/22' : scope.instance,
          workspace: account.id,
        },
        tasks,
        sync: async () => {},
      },
      rpc: {
        request: async (method: string, p: Record<string, string> = {}) => {
          const task = tasks.get(p.threadId)!;
          switch (method) {
            case 'account/read':
              return { userId: 'user', account: { type: 'chatgpt' } };
            case 'account/rateLimits/read':
              return { accountId: account.id, rateLimits: account.snapshot.quota };
            case 'thread/read':
              if (task.operation === 'interrupted') await fixture.confirmation();
              return { thread: { id: task.threadId, cwd: task.cwd, status: task.status } };
            case 'thread/goal/get':
              return {
                goal: task.goal ? { status: task.goal, createdAt: 12, objective: 'test' } : null,
              };
            case 'thread/goal/set':
              task.setGoal('active');
              return { goal: { status: 'active' } };
            case 'thread/turns/list':
              return {
                data: [
                  {
                    id: task.turnId,
                    status: task.operation,
                    error:
                      task.operation === 'failed' ? { codexErrorInfo: 'usageLimitExceeded' } : null,
                    items: [
                      ...history(task.threadId),
                      {
                        id: 'cmd-' + task.threadId,
                        type: 'commandExecution',
                        status: task.operation,
                      },
                      ...(reopened && lateCommands.has(task.threadId)
                        ? [
                            {
                              type: 'commandExecution',
                              id: lateCommands.get(task.threadId),
                              status: 'failed',
                            },
                          ]
                        : []),
                    ],
                  },
                ],
              };
            case 'turn/interrupt':
              task.status = { type: 'idle' };
              task.operation = 'interrupted';
              await fixture.interruptReply();
              return {};
            case 'turn/start':
              starts.push(p);
              return { turn: { id: 'new-' + p.threadId } };
            default:
              throw Error(method);
          }
        },
      },
    };
  }
  let link: ReturnType<typeof connection> | null = connection(0);
  let destination = 2;
  const reopen = vi.fn(async () => {
    link = connection(destination, true);
    return 20;
  });
  const desktop = {
    connection: () => link,
    idleInstallation: () => (!link ? { launcher: 'chat' } : null),
    reopen,
    recoveryConnection: () => link,
  } as unknown as SharedDesktop;
  fixture.stop.mockImplementation((idle: () => boolean) => {
    if (!idle()) throw Error('not idle');
    link = null;
  });
  const signal = vi.fn();
  const automation = new DesktopAutomation(desktop, signal);
  const patch = (status: string) =>
    tasks.get('two')!.apply({
      method: status === 'inProgress' ? 'item/started' : 'item/completed',
      params: {
        threadId: 'two',
        turnId: 'turn-two',
        item: { id: 'patch', type: 'fileChange', status },
      },
    });
  function start(used = 95, exclude: number[] = []) {
    rows[0].snapshot.quota.primary.usedPercent = used;
    automation.setRotationExclusions(exclude.map((i) => preferenceKey(rows[i])));
    automation.configure({ autoSwitch: true, recoverOnRestart: false });
  }
  function renew(index: number) {
    destination = index;
    const a = rows[index];
    a.snapshot.quota.primary.usedPercent = 0;
    a.snapshot.quota.primary.resetsAt = Date.now() + 18000000;
    a.snapshot.lastUpdatedAt = Date.now();
    fixture.probe.mockReset().mockResolvedValue({
      status: { ...a.snapshot, liveAccountIdentityKey: getCodexRecordIdentityKey(a) },
    });
    fixture.active.mockResolvedValue({ ...a, isActive: true });
  }
  return {
    desktop,
    signal,
    starts,
    rows,
    reopen,
    patch,
    start,
    automation,
    renew,
    tasks,
    lateCommands,
    unanswered,
  };
}

it('leaves the running desktop alone when an update wins the lock and re-arms after restart', async () => {
  const prior = scenario();
  fixture.acquireSwitch.mockImplementationOnce(markUpdateInstallQuitIntent);
  prior.start();
  await vi.waitFor(() => expect(fixture.acquireSwitch).toHaveBeenCalledOnce());
  expect(fixture.probe).not.toHaveBeenCalled();
  expect(fixture.stop).not.toHaveBeenCalled();
  expect(fixture.switch).not.toHaveBeenCalled();
  expect(fixture.data.has('desktop.recovery')).toBe(false);
  expect(fixture.data.has('desktop.lastAttempt')).toBe(false);

  resetQuitIntentForTesting();
  const restarted = scenario();
  restarted.start(94);
  await vi.waitFor(() => expect(restarted.desktop.automationStatus?.().state).toBe('ready'));
  restarted.rows[0].snapshot.quota.primary.usedPercent = 95;
  restarted.desktop.onActivity?.();
  await vi.waitFor(() => expect(restarted.signal).toHaveBeenCalledWith('done'));
  expect(fixture.switch).toHaveBeenCalledOnce();
  expect(restarted.starts).toHaveLength(2);
});

it('at 5% skips a stale recommendation, switches teams and resumes both projects without text', async () => {
  const { desktop, signal, starts, rows, patch, start } = scenario();
  const resumed = vi.fn();
  desktop.onRecovered = resumed;
  patch('inProgress');
  start(94);
  await vi.waitFor(() => expect(desktop.automationStatus?.().state).toBe('ready'));
  expect(fixture.probe).not.toHaveBeenCalled();
  rows[0].snapshot.quota.primary.usedPercent = 95;
  desktop.onActivity?.();
  await vi.waitFor(() => expect(desktop.automationStatus?.().state).toBe('unsafe'));
  expect(fixture.stop).not.toHaveBeenCalled();
  patch('completed');
  desktop.onActivity?.();
  await vi.waitFor(() => expect(signal).toHaveBeenCalled(), { timeout: 2000 });
  expect(signal.mock.calls).toEqual([['done']]);
  expect(fixture.probe).toHaveBeenCalledTimes(2);
  expect(resumed).toHaveBeenCalledTimes(2);
  expect(resumed).toHaveBeenCalledWith({
    thread: 'one',
    turn: 'turn-one',
    project: fingerprint('/projects/one'),
    source: fingerprint(preferenceKey(rows[0])),
    target: fingerprint(preferenceKey(rows[2])),
    next: 'new-one',
  });
  expect(fixture.stop).toHaveBeenCalledOnce();
  expect(fixture.switch).toHaveBeenCalledWith('a', 'b', expect.any(String));
  expect(starts).toEqual(
    ['one', 'two'].map((threadId) => ({
      threadId,
      turnTrigger: 'resume_interrupted_task',
      input: [],
    })),
  );
  expect(fixture.data.get('desktop.recovery')).toBeNull();
});

it.each(['managed', 'external', 'lingering'])(
  'checks a %s browser helper before and after desktop shutdown',
  async (kind) => {
    const { signal, start, starts, reopen } = scenario();
    const child = {
      isBusy: true,
      inspectionFailed: false,
      blockers: [
        { pid: 14, ppid: 13, kind: 'global', command: 'codex app-server --listen stdio://' },
      ],
    };
    fixture.client.mockImplementation((pid: number) => pid === 14 && kind !== 'external');
    fixture.inspect
      .mockResolvedValueOnce(child)
      .mockResolvedValue(kind === 'lingering' ? child : idle);
    start();
    await vi.waitFor(() => expect(signal).toHaveBeenCalled());
    expect(fixture.client).toHaveBeenCalledWith(14);
    expect(fixture.stop).toHaveBeenCalledTimes(kind === 'external' ? 0 : 1);
    expect(fixture.switch).toHaveBeenCalledTimes(kind === 'managed' ? 1 : 0);
    expect(reopen).toHaveBeenCalledTimes(kind === 'managed' ? 1 : 0);
    expect(starts).toHaveLength(kind === 'managed' ? 2 : 0);
    expect(signal.mock.calls[0][0]).toBe(
      kind === 'managed' ? 'done' : kind === 'external' ? 'blocked' : 'waitingQuota',
    );
  },
);

it('waits for a reparented relay to exit before committing one switch', async () => {
  const { signal, starts, start, reopen } = scenario();
  fixture.inspect
    .mockResolvedValueOnce(idle)
    .mockResolvedValueOnce(draining)
    .mockResolvedValueOnce(draining);
  fixture.switch.mockImplementation(async () => ({
    code: fixture.inspect.mock.calls.length >= 4 ? 'completed' : 'external_process',
  }));
  start();
  await vi.waitFor(() => expect(signal).toHaveBeenCalled());
  expect(signal.mock.calls).toEqual([['done']]);
  expect(fixture.switch).toHaveBeenCalledOnce();
  expect(reopen).toHaveBeenCalledOnce();
  expect(starts).toHaveLength(2);
});

it.each([
  ['a persistent blocker', draining],
  ['failed process inspection', { isBusy: true, inspectionFailed: true, blockers: [] }],
] as const)('keeps checkpoints without opening the source after %s', async (_, state) => {
  const { signal, starts, start, reopen } = scenario();
  fixture.inspect.mockResolvedValueOnce(idle).mockResolvedValue(state);
  start();
  await vi.waitFor(() => expect(signal).toHaveBeenCalled());
  expect(fixture.stop).toHaveBeenCalledOnce();
  expect(fixture.switch).not.toHaveBeenCalled();
  expect(reopen).not.toHaveBeenCalled();
  expect(starts).toEqual([]);
  expect(fixture.data.get('desktop.recovery')).toMatchObject({
    phase: 'waitingQuota',
    tasks: [{ stage: 'saved' }, { stage: 'saved' }],
  });
});

it('does not reopen the depleted account if the coordinator rejects the commit', async () => {
  const { signal, starts, start, reopen, rows } = scenario();
  fixture.switch.mockResolvedValue({ code: 'external_process' });
  fixture.active.mockResolvedValue(rows[0]);
  start();
  await vi.waitFor(() => expect(signal).toHaveBeenCalled());
  expect(signal.mock.calls).toEqual([['waitingQuota']]);
  expect(fixture.switch).toHaveBeenCalledOnce();
  expect(reopen).not.toHaveBeenCalled();
  expect(starts).toEqual([]);
});

it('requires the committed target identity before launching ChatGPT', async () => {
  const { signal, starts, start, reopen, rows } = scenario();
  fixture.active.mockResolvedValue({ ...rows[0], id: rows[2].id });
  start();
  await vi.waitFor(() => expect(signal).toHaveBeenCalled());
  expect(signal.mock.calls).toEqual([['review']]);
  expect(fixture.switch).toHaveBeenCalledOnce();
  expect(reopen).not.toHaveBeenCalled();
  expect(starts).toEqual([]);
});

it('does not resume on a target that has lost its quota since the probe', async () => {
  const { signal, starts, start, reopen, rows } = scenario();
  fixture.switch.mockImplementation(async () => {
    rows[2].snapshot.quota.primary.usedPercent = 100;
    return { code: 'completed' };
  });
  start();
  await vi.waitFor(() => expect(signal).toHaveBeenCalled());
  expect(starts).toEqual([]);
  expect(reopen).toHaveBeenCalledOnce();
  expect(fixture.switch).toHaveBeenLastCalledWith('b', 'a', expect.any(String));
  expect(fixture.data.get('desktop.recovery')).toMatchObject({ phase: 'review' });
});

it('skips excluded targets and rotates away from a manually selected excluded source', async () => {
  const { start, signal, renew, rows } = scenario();
  renew(2);
  fixture.data.set('desktop.lastAttempt', {
    user: fingerprint(preferenceKey(rows[0])),
    period: ['codex', 300, rows[0].snapshot.quota.primary.resetsAt],
  });
  start(95, [0, 1]);
  await vi.waitFor(() => expect(signal).toHaveBeenCalledWith('done'));
  expect(fixture.probe).toHaveBeenCalledOnce();
  expect(fixture.switch).toHaveBeenCalledWith('a', 'b', expect.any(String));
});

it.each([0, 2])(
  'waits without a server across manager restart and resumes once on renewed row %i',
  async (index) => {
    const { start, signal, rows, desktop, renew, starts, reopen } = scenario();
    for (const a of rows) a.snapshot.quota.primary.usedPercent = 100;
    start(100, [1]);
    await vi.waitFor(() => expect(signal).toHaveBeenCalledWith('waitingQuota'));
    expect(fixture.stop).toHaveBeenCalledOnce();
    expect(fixture.switch).not.toHaveBeenCalled();
    expect(desktop.connection()).toBeNull();
    expect(fixture.data.get('desktop.recovery')).toMatchObject({
      phase: 'waitingQuota',
      tasks: [{ stage: 'saved' }, { stage: 'saved' }],
    });
    const fresh = new DesktopAutomation(desktop, signal);
    expect(fresh.allowsDesktopLaunch()).toBe(false);
    fresh.configure({ autoSwitch: true, recoverOnRestart: false });
    await vi.waitFor(() => expect(desktop.automationStatus?.().state).toBe('waitingQuota'));
    expect(reopen).not.toHaveBeenCalled();
    renew(1);
    fresh.setRotationExclusions([preferenceKey(rows[1])]);
    await new Promise((resolve) => setTimeout(resolve, 240));
    expect(fixture.probe).not.toHaveBeenCalled();
    expect(reopen).not.toHaveBeenCalled();
    renew(index);
    fresh.setRotationExclusions([preferenceKey(rows[1])]);
    await vi.waitFor(() => expect(signal).toHaveBeenCalledWith('done'));
    expect(fixture.switch).toHaveBeenCalledTimes(index === 0 ? 0 : 1);
    expect(reopen).toHaveBeenCalledOnce();
    expect(starts).toHaveLength(2);
    expect(fixture.data.get('desktop.recovery')).toBeNull();
    expect(fixture.stop).toHaveBeenCalledOnce();
  },
);

it('does not interrupt approval requests or close the desktop on a failed quota probe', async () => {
  const { tasks, start, desktop } = scenario();
  tasks.get('one')!.status = { type: 'active', activeFlags: ['waitingOnApproval'] };
  fixture.probe.mockReset().mockRejectedValue(Error('offline'));
  start();
  await vi.waitFor(() => expect(desktop.automationStatus?.().state).toBe('blocked'));
  expect(fixture.stop).not.toHaveBeenCalled();
  expect(fixture.switch).not.toHaveBeenCalled();
});

it('retries after external processes drain with a fresh transaction and no second interruption', async () => {
  const { start, signal, desktop, renew, starts } = scenario();
  fixture.switch.mockResolvedValueOnce({ code: 'external_process' });
  start();
  await vi.waitFor(() => expect(signal).toHaveBeenCalledWith('waitingQuota'));
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 11000);
  try {
    renew(2);
    desktop.onActivity?.();
    await vi.waitFor(() => expect(signal).toHaveBeenCalledWith('done'));
    expect(fixture.switch).toHaveBeenCalledTimes(2);
    expect(fixture.switch.mock.calls[0][2]).not.toEqual(fixture.switch.mock.calls[1][2]);
    expect(fixture.stop).toHaveBeenCalledOnce();
    expect(starts).toHaveLength(2);
  } finally {
    clock.mockRestore();
  }
});

it('confirms an interrupted turn after a lost response without sending duplicate requests', async () => {
  const { start, signal, starts } = scenario();
  fixture.interruptReply.mockRejectedValueOnce(Error('timeout'));
  fixture.confirmation.mockRejectedValueOnce(Error('busy'));
  start();
  await vi.waitFor(() => expect(signal).toHaveBeenCalledWith('done'));
  expect(fixture.interruptReply).toHaveBeenCalledTimes(2);
  expect(starts).toHaveLength(2);
});

it('will not close or switch when the interruption cannot be verified', async () => {
  const { start, signal, starts } = scenario();
  fixture.confirmation.mockRejectedValue(Error('unavailable'));
  start();
  await vi.waitFor(() => expect(signal).toHaveBeenCalledWith('review'));
  expect(fixture.interruptReply).toHaveBeenCalledOnce();
  expect(fixture.stop).not.toHaveBeenCalled();
  expect(fixture.switch).not.toHaveBeenCalled();
  expect(starts).toHaveLength(0);
});

it('includes commands started on the next thread while the first interrupt is pending', async () => {
  const { start, signal, tasks, starts, lateCommands } = scenario();
  fixture.interruptReply.mockImplementationOnce(() => {
    tasks.get('two')!.apply({
      method: 'item/started',
      params: {
        threadId: 'two',
        turnId: 'turn-two',
        item: { type: 'commandExecution', id: 'late', status: 'inProgress' },
      },
    });
    lateCommands.set('two', 'late');
  });
  start();
  await vi.waitFor(() => expect(signal).toHaveBeenCalledWith('done'));
  expect(starts).toHaveLength(2);
  expect(fixture.data.get('desktop.recovery')).toBeNull();
});

it('does not replay an unrecognized command or strand independent threads in review', async () => {
  const { start, signal, tasks, starts, lateCommands, desktop } = scenario();
  lateCommands.set('one', 'unknown');
  start();
  await vi.waitFor(() => expect(signal).toHaveBeenCalledWith('review'));
  expect(starts).toEqual([expect.objectContaining({ threadId: 'two' })]);
  expect(fixture.data.get('desktop.recovery')).toMatchObject({
    phase: 'review',
    tasks: [{ stage: 'review' }, { stage: 'sent' }],
  });
  for (const task of tasks.values()) {
    task.turnId = 'continued-' + task.threadId;
    task.operation = 'inProgress';
    task.status = { type: 'active' };
  }
  desktop.onActivity?.();
  await vi.waitFor(() => expect(fixture.data.get('desktop.recovery')).toBeNull());
  await vi.waitFor(() => expect(fixture.data.get('desktop.taskReview')).toEqual([]));
  expect(starts).toHaveLength(1);
  expect(fixture.switch).toHaveBeenCalledOnce();
});

it('keeps a task warning without blocking the next rotation after a verified manual switch', async () => {
  const { rows, start, tasks, desktop, starts, signal, automation } = scenario();
  const at = Date.now() - 60000;
  const old = {
    phase: 'review',
    source: 'previous',
    target: 'other',
    transaction: 'old',
    instance: '9/8/7',
    manual: '',
    at,
    tasks: ['one', 'two'].map((thread) => ({
      thread,
      project: fingerprint('/projects/' + thread),
      turn: 'turn-' + thread,
      goal: null,
      goalStatus: null,
      step: null,
      safe: true,
      waiting: false,
      stage: thread === 'one' ? 'review' : 'natural',
    })),
  };
  fixture.data.set('desktop.recovery', old);
  fixture.active.mockResolvedValue(rows[0]);
  tasks.delete('two');
  fixture.laterSwitch.mockReturnValue(false);
  start(94);
  await vi.waitFor(() => expect(signal).toHaveBeenCalledWith('review'));
  expect(fixture.data.get('desktop.recovery')).toEqual(old);
  expect(fixture.laterSwitch).toHaveBeenCalledWith('a', at);
  fixture.laterSwitch.mockReturnValue(true);
  desktop.onActivity?.();
  await vi.waitFor(() =>
    expect(desktop.automationStatus?.()).toMatchObject({ state: 'ready', needsReview: true }),
  );
  expect(fixture.data.get('desktop.recovery')).toBeNull();
  expect(fixture.data.get('desktop.taskReview')).toEqual([
    { thread: 'one', project: fingerprint('/projects/one'), turn: 'turn-one' },
  ]);
  expect(starts).toEqual([]);
  expect(fixture.switch).not.toHaveBeenCalled();
  await automation.dismiss();
  await vi.waitFor(() =>
    expect(desktop.automationStatus?.()).toMatchObject({ state: 'ready', needsReview: false }),
  );
  expect(fixture.data.get('desktop.taskReview')).toEqual([]);
  rows[0].snapshot.quota.primary.usedPercent = 95;
  fixture.active.mockResolvedValue({ ...rows[2], isActive: true });
  tasks.get('one')!.turnId = 'new-one';
  desktop.onActivity?.();
  await vi.waitFor(() => expect(fixture.switch).toHaveBeenCalledOnce());
});

it('keeps quota monitoring active while a failed turn is awaiting review', async () => {
  const { rows, start, desktop, tasks, signal, starts } = scenario();
  fixture.data.set('desktop.taskReview', [
    { thread: 'one', project: fingerprint('/projects/one'), turn: 'old' },
  ]);
  const stopped = tasks.get('one')!;
  stopped.status = { type: 'idle' };
  stopped.operation = 'failed';
  start(94);
  await vi.waitFor(() =>
    expect(desktop.automationStatus?.()).toMatchObject({ state: 'ready', needsReview: true }),
  );
  rows[0].snapshot.quota.primary.usedPercent = 95;
  desktop.onActivity?.();
  await vi.waitFor(() => expect(signal).toHaveBeenCalledWith('done'));
  expect(starts).toEqual([expect.objectContaining({ threadId: 'two' })]);
  expect(desktop.automationStatus?.().needsReview).toBe(true);
});

it('reconciles a completed unloaded turn using only history and never resumes it', async () => {
  const { start, desktop, tasks, starts } = scenario();
  const link = desktop.connection()!;
  const request = vi.spyOn(link.rpc, 'request').mockImplementation(async (method) => {
    if (method === 'thread/read')
      return { thread: { id: 'one', cwd: '/projects/one', status: { type: 'notLoaded' } } };
    if (method === 'thread/turns/list') return { data: [{ id: 'later', status: 'completed' }] };
    throw Error('unexpected ' + method);
  });
  tasks.delete('one');
  fixture.data.set('desktop.taskReview', [
    { thread: 'one', project: fingerprint('/projects/one'), turn: 'old' },
  ]);
  start(94);
  await vi.waitFor(() =>
    expect(desktop.automationStatus?.()).toMatchObject({ state: 'ready', needsReview: false }),
  );
  expect(request.mock.calls.map((c) => c[0])).toEqual(['thread/read', 'thread/turns/list']);
  expect(starts).toEqual([]);
  expect(fixture.data.get('desktop.taskReview')).toEqual([]);
});

function failQuota(task: DesktopTask, code = 'usageLimitExceeded') {
  task.apply({
    method: 'thread/status/changed',
    params: { threadId: task.threadId, status: { type: 'systemError' } },
  });
  task.apply({
    method: 'turn/completed',
    params: {
      threadId: task.threadId,
      turn: {
        id: task.turnId,
        status: 'failed',
        items: [],
        error: { codexErrorInfo: code },
      },
    },
  });
}

it('parks a failed goal alongside running work at 6% remaining and recovers each once', async () => {
  const { tasks, start, signal, rows, renew, starts, desktop, automation } = scenario();
  const task = tasks.get('one')!;
  task.setGoal('usageLimited');
  failQuota(task);
  rows[1].snapshot.quota.primary.usedPercent = rows[2].snapshot.quota.primary.usedPercent = 100;
  start(94);
  await vi.waitFor(() => expect(signal).toHaveBeenCalledWith('waitingQuota'));
  expect(fixture.interruptReply).toHaveBeenCalledOnce();
  expect(fixture.data.get('desktop.recovery')).toMatchObject({
    phase: 'waitingQuota',
    tasks: expect.arrayContaining([
      expect.objectContaining({ thread: 'one', quotaFailure: true, stage: 'saved' }),
      expect.objectContaining({ thread: 'two', stage: 'saved' }),
    ]),
  });
  renew(2);
  automation.setRotationExclusions([]);
  await vi.waitFor(() => expect(signal).toHaveBeenCalledWith('done'));
  expect(starts.map((v) => v.threadId).sort()).toEqual(['one', 'two']);
  expect(task.goal).toBe('active');
  expect(desktop.automationStatus?.().needsReview).toBe(false);
});

it('switches on a workspace credit signal independently of both percentages', async () => {
  const { desktop, signal, start, starts } = scenario();
  Object.assign(desktop.connection()!.sample!.quota, { workspaceLimitReached: true });
  start(25);
  await vi.waitFor(() => expect(signal).toHaveBeenCalledWith('done'));
  expect(starts).toHaveLength(2);
});

it('leaves unrelated failed turns alone even if the quota threshold is reached', async () => {
  const { tasks, start, signal, starts } = scenario();
  failQuota(tasks.get('one')!, 'internalServerError');
  start();
  await vi.waitFor(() => expect(signal).toHaveBeenCalledWith('done'));
  expect(starts).toEqual([expect.objectContaining({ threadId: 'two' })]);
});

it('does not send an interrupt to a task that ran out of quota during another interrupt', async () => {
  const { tasks, start, signal, starts } = scenario();
  fixture.interruptReply.mockImplementationOnce(() => failQuota(tasks.get('two')!));
  start();
  await vi.waitFor(() => expect(signal).toHaveBeenCalledWith('done'));
  expect(fixture.interruptReply).toHaveBeenCalledOnce();
  expect(starts.map((t) => t.threadId)).toEqual(['one', 'two']);
});

it('uses the failed turn history when quota wins the race with an interrupt', async () => {
  const { tasks, start, signal, starts } = scenario();
  fixture.interruptReply.mockImplementationOnce(() => failQuota(tasks.get('one')!));
  start();
  await vi.waitFor(() => expect(signal).toHaveBeenCalledWith('done'));
  expect(fixture.interruptReply).toHaveBeenCalledTimes(2);
  expect(starts.map((t) => t.threadId)).toEqual(['one', 'two']);
});

it.each(['paused', 'blocked', 'complete', 'budgetLimited'] as const)(
  'keeps %s goals out of quota retries without dropping other tasks',
  async (status) => {
    const { tasks, start, signal, starts } = scenario();
    const failed = tasks.get('one')!;
    failQuota(failed);
    failed.setGoal(status);
    start(20);
    await vi.waitFor(() => expect(signal).toHaveBeenCalledWith('done'));
    expect(starts.map((t) => t.threadId)).toEqual(['two']);
    expect(fixture.data.get('desktop.taskReview')).toEqual([
      expect.objectContaining({ thread: 'one' }),
    ]);
  },
);

it('does not immediately reopen the denied workspace when ordinary quota is still high', async () => {
  const { tasks, rows, desktop, start, signal, renew, reopen } = scenario();
  failQuota(tasks.get('one')!);
  rows[1].snapshot.quota.primary.usedPercent = rows[2].snapshot.quota.primary.usedPercent = 100;
  start(30);
  await vi.waitFor(() => expect(signal).toHaveBeenCalledWith('waitingQuota'));
  renew(0);
  const fresh = new DesktopAutomation(desktop, signal);
  fresh.setRotationExclusions([]);
  fresh.configure({ autoSwitch: true, recoverOnRestart: false });
  await vi.waitFor(() => expect(desktop.automationStatus?.().state).toBe('waitingQuota'));
  expect(fixture.probe).not.toHaveBeenCalled();
  expect(reopen).not.toHaveBeenCalled();
  renew(2);
  fresh.setRotationExclusions([]);
  await vi.waitFor(() => expect(signal).toHaveBeenCalledWith('done'));
  expect(fixture.switch).toHaveBeenCalledWith('a', 'b', expect.any(String));
});

it('does not pick up old quota errors merely because a conversation is loaded', () => {
  const task = new DesktopTask(
    { instance: '1', account: 'a', workspace: 'w' },
    {
      id: 'one',
      cwd: '/example',
      status: { type: 'idle' },
      turns: [{ id: 'old', status: 'failed', error: { codexErrorInfo: 'usageLimitExceeded' } }],
    },
  );
  expect(task.quotaFailure).toBe(false);
  failQuota(task);
  expect(task.quotaFailure).toBe(true);
  task.apply({
    method: 'turn/started',
    params: { threadId: 'one', turn: { id: 'new', status: 'inProgress' } },
  });
  expect(task.quotaFailure).toBe(false);
});

it.each(['waitingOnApproval', 'waitingOnUserInput'] as const)(
  'pauses %s without making a decision and recovers the other denied project',
  async (flag) => {
    const { tasks, desktop, start, signal, starts, automation } = scenario();
    tasks.get('two')!.status = { type: 'active', activeFlags: [flag] };
    failQuota(tasks.get('one')!);
    start(35);
    await vi.waitFor(() => expect(signal).toHaveBeenCalledWith('done'));
    expect(fixture.interruptReply).toHaveBeenCalledOnce();
    expect(fixture.switch).toHaveBeenCalledOnce();
    expect(starts.map((t) => t.threadId)).toEqual(['one']);
    expect(desktop.automationStatus?.().needsReview).toBe(true);
    expect(automation.decisionNotices()).toEqual([
      {
        key: expect.any(String),
        label: 'two',
        decision: flag === 'waitingOnApproval' ? 'approval' : 'question',
      },
    ]);
    expect(fixture.data.get('desktop.recovery')).toBeNull();
  },
);

it('does not loop on a past question when both turns have hit the usage limit', async () => {
  const { tasks, start, signal, starts, unanswered, automation } = scenario();
  unanswered.add('one');
  for (const task of tasks.values()) {
    failQuota(task);
    expect(task.waiting).toBe(false);
  }
  start(100);
  await vi.waitFor(() => expect(signal).toHaveBeenCalledWith('done'));
  expect(fixture.interruptReply).not.toHaveBeenCalled();
  expect(fixture.switch).toHaveBeenCalledOnce();
  expect(starts.map((t) => t.threadId)).toEqual(['two']);
  expect(automation.decisionNotices()).toMatchObject([{ decision: 'question' }]);
  expect(fixture.data.get('desktop.recovery')).toBeNull();
});

it('keeps an idle question out of the restart journal and quota parking', async () => {
  const { tasks, start, signal, starts, rows, automation, renew } = scenario();
  const first = tasks.get('one')!;
  first.status = { type: 'idle' };
  first.operation = 'completed';
  first.questionId = 'pending';
  rows[1].snapshot.quota.primary.usedPercent = rows[2].snapshot.quota.primary.usedPercent = 100;
  start(100);
  automation.configure({ autoSwitch: true, recoverOnRestart: true });
  await vi.waitFor(() => expect(signal).toHaveBeenCalledWith('waitingQuota'));
  expect(fixture.data.get('desktop.recovery')).toMatchObject({ tasks: [{ thread: 'two' }] });
  expect(automation.decisionNotices()).toMatchObject([{ decision: 'question' }]);
  expect(automation.parkedSessions()).toEqual(['two']);
  renew(2);
  automation.setRotationExclusions([]);
  await vi.waitFor(() => expect(signal).toHaveBeenCalledWith('done'));
  expect(starts.map((t) => t.threadId)).toEqual(['two']);
  expect(fixture.interruptReply).toHaveBeenCalledOnce();
});

it('separates a question that arrives while the first project is stopping', async () => {
  const { tasks, start, signal, starts } = scenario();
  fixture.interruptReply.mockImplementationOnce(() => {
    tasks.get('two')!.questionId = 'late';
  });
  start();
  await vi.waitFor(() => expect(signal).toHaveBeenCalledWith('done'));
  expect(starts.map((t) => t.threadId)).toEqual(['one']);
  expect(fixture.data.get('desktop.taskReview')).toMatchObject([
    { thread: 'two', decision: 'question' },
  ]);
});

it('only cancels a pending file operation with an exact ticket and checks the interrupt', async () => {
  const { tasks, start, signal, starts, patch, desktop } = scenario();
  patch('inProgress');
  const t = tasks.get('two')!;
  const request = (id: number, itemId: string) =>
    t.apply({
      method: 'item/fileChange/requestApproval',
      id,
      params: { threadId: 'two', turnId: 'turn-two', itemId },
    });
  request(1, 'other');
  start();
  await vi.waitFor(() => expect(desktop.automationStatus?.().state).toBe('unsafe'));
  expect(fixture.stop).not.toHaveBeenCalled();
  request(2, 'patch');
  desktop.onActivity?.();
  await vi.waitFor(() => expect(signal).toHaveBeenCalledWith('done'));
  expect(starts.map((t) => t.threadId)).toEqual(['one']);
});

it('does not switch on an unconfirmed interruption even with a pending decision', async () => {
  const { tasks, start, signal } = scenario();
  tasks.get('one')!.questionId = 'question';
  fixture.confirmation.mockRejectedValue(Error('unavailable'));
  start();
  await vi.waitFor(() => expect(signal).toHaveBeenCalledWith('review'));
  expect(fixture.switch).not.toHaveBeenCalled();
  expect(fixture.stop).not.toHaveBeenCalled();
});

it('allows a renewed workspace only after a fresh probe following the denied period', async () => {
  const { tasks, rows, desktop, start, signal, renew, reopen } = scenario();
  failQuota(tasks.get('one')!);
  rows[1].snapshot.quota.primary.usedPercent = rows[2].snapshot.quota.primary.usedPercent = 100;
  start(20);
  await vi.waitFor(() => expect(signal).toHaveBeenCalledWith('waitingQuota'));
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 101000);
  try {
    renew(0);
    desktop.onActivity?.();
    await vi.waitFor(() => expect(signal).toHaveBeenCalledWith('done'));
    expect(fixture.probe).toHaveBeenCalledOnce();
    expect(reopen).toHaveBeenCalledOnce();
    expect(fixture.switch).not.toHaveBeenCalled();
  } finally {
    clock.mockRestore();
  }
});
