import { beforeEach, expect, it, vi } from 'vitest';
import { managedInstance } from '../../codex/desktop/managed';

const fixture = vi.hoisted(() => ({
  processes: new Map<number, { exe: string; parent: number; start: string }>(),
  args: new Map<number, string[]>(),
}));
vi.mock('../../codex/desktop/linux', () => ({
  runtimeDirectory: () => '/run/test',
  processInfo: (pid: number) => fixture.processes.get(pid) ?? null,
  serverEndpoint: () => null,
}));
vi.mock('../../codex/codexAuth', () => ({ getCodexHomePath: () => '/mock' }));
vi.mock('node:fs', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:fs')>();
  return {
    ...original,
    default: {
      ...original,
      readFileSync: (file: string) => {
        const pid = Number(/^\/proc\/(\d+)\/cmdline$/.exec(file)?.[1]);
        const args = fixture.args.get(pid);
        if (!args) throw Error('unavailable');
        return args.join('\0') + '\0';
      },
    },
  };
});
const install = {
  launcher: '/app/run',
  desktop: '/app/ChatGPT',
  cli: '/bin/codex',
  node: '/app/resources/node',
  version: '1',
};
const scope = { account: 'a', workspace: 'w', instance: '10/12/120' };
const helper = '/app/resources/cua_node/bin/node_repl';
beforeEach(() => {
  fixture.processes = new Map([
    [10, { exe: install.desktop, parent: 1, start: '100' }],
    [12, { exe: install.cli, parent: 11, start: '120' }],
    [13, { exe: helper, parent: 12, start: '130' }],
    [14, { exe: install.cli, parent: 13, start: '140' }],
  ]);
  fixture.args = new Map([
    [13, [helper, '--require-browser-access']],
    [14, [install.cli, 'app-server', '--listen', 'stdio://']],
  ]);
});
it.runIf(process.platform === 'linux')(
  'recognizes the browser stdio server belonging to this exact managed Codex instance',
  () => {
    expect(managedInstance(scope, install).client(14)).toBe(true);
  },
);
it.each([
  'unrelated parent',
  'other helper',
  'other CLI',
  'interactive',
  'socket server',
  'unreadable',
  'reused server',
  'missing helper',
])('keeps a blocker for %s', (reason) => {
  const { processes, args } = fixture;
  if (reason === 'unrelated parent') processes.get(13)!.parent = 42;
  if (reason === 'other helper') processes.get(13)!.exe = '/elsewhere/node_repl';
  if (reason === 'other CLI') processes.get(14)!.exe = '/elsewhere/codex';
  if (reason === 'interactive') args.set(14, [install.cli, 'exec', 'app-server']);
  if (reason === 'socket server') args.get(14)![3] = 'unix:///tmp/other';
  if (reason === 'unreadable') args.delete(14);
  if (reason === 'reused server') processes.get(12)!.start = '121';
  if (reason === 'missing helper') processes.delete(13);
  expect(managedInstance(scope, install).client(14)).toBe(false);
});
