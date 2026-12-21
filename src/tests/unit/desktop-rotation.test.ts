import { beforeEach, expect, it, vi } from 'vitest';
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
  active: vi.fn(),
}));
vi.mock('../../codex/codexAuthOperationLock', () => ({
  runWithCodexAuthOperationLock: (run: () => unknown) => run(),
}));
vi.mock('../../codex/codexSwitchLock', () => ({
  runWithCodexSwitchLock: (run: () => unknown) => run(),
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
    exact: () => true,
    manual: () => '',
    freeze: () => () => {},
    stop: fixture.stop,
  }),
}));
vi.mock('../../codex/desktop/publishQuota', () => ({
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
  fixture.probe.mockRejectedValueOnce(Error('expired')).mockResolvedValue({
    status: { ...rows[2].snapshot, liveAccountIdentityKey: getCodexRecordIdentityKey(rows[2]) },
  });
  fixture.switch.mockResolvedValue({ code: 'completed' });
  fixture.active.mockResolvedValue({ ...rows[2], isActive: true });
  const scope = { account: 'user', workspace: 'a', instance: '10/11/12' };
  const history = (id: string) =>
    id === 'one'
      ? [
          { type: 'agentMessage', id: 'question', questions: [{}] },
          { type: 'userMessage', id: 'answer' },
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
  const starts: unknown[] = [];
  function connection(index: number) {
    const account = rows[index];
    return {
      install: { launcher: 'chat' },
      sample: account.snapshot,
      index: {
        complete: true,
        scope: { ...scope, instance: index ? '20/21/22' : scope.instance, workspace: account.id },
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
              return { thread: { id: task.threadId, cwd: task.cwd, status: task.status } };
            case 'thread/goal/get':
              return { goal: null };
            case 'thread/turns/list':
              return {
                data: [
                  {
                    id: task.turnId,
                    status: task.operation,
                    items: [
                      ...history(task.threadId),
                      {
                        id: 'cmd-' + task.threadId,
                        type: 'commandExecution',
                        status: task.operation,
                      },
                    ],
                  },
                ],
              };
            case 'turn/interrupt':
              task.status = { type: 'idle' };
              task.operation = 'interrupted';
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
  let link = connection(0);
  const reopen = vi.fn(async () => {
    link = connection(2);
    return 20;
  });
  const desktop = {
    connection: () => link,
    reopen,
    recoveryConnection: () => link,
  } as unknown as SharedDesktop;
  fixture.stop.mockImplementation((idle: () => boolean) => {
    if (!idle()) throw Error('not idle');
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
  function start(used = 95) {
    rows[0].snapshot.quota.primary.usedPercent = used;
    automation.setArchived([]);
    automation.configure({ autoSwitch: true, recoverOnRestart: false });
  }
  return { desktop, signal, starts, rows, reopen, patch, start };
}

it('at 5% skips a stale recommendation, switches teams and resumes both projects without text', async () => {
  const { desktop, signal, starts, rows, patch, start } = scenario();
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
    phase: 'review',
    tasks: [{ stage: 'saved' }, { stage: 'saved' }],
  });
});

it('does not reopen the depleted account if the coordinator rejects the commit', async () => {
  const { signal, starts, start, reopen, rows } = scenario();
  fixture.switch.mockResolvedValue({ code: 'external_process' });
  fixture.active.mockResolvedValue(rows[0]);
  start();
  await vi.waitFor(() => expect(signal).toHaveBeenCalled());
  expect(signal.mock.calls).toEqual([['review']]);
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
