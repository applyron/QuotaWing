import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockExecFile, mockIsOwnedCodexAppServerProcess, mockReadFile } = vi.hoisted(() => ({
  mockExecFile: vi.fn(),
  mockIsOwnedCodexAppServerProcess: vi.fn(),
  mockReadFile: vi.fn(),
}));

vi.mock('child_process', () => ({
  default: {
    execFile: mockExecFile,
  },
  execFile: mockExecFile,
}));

vi.mock('fs/promises', () => ({
  default: {
    readFile: mockReadFile,
  },
  readFile: mockReadFile,
}));

vi.mock('../../codex/codexAuth', () => ({
  getCodexHomePath: () => '/home/test/.codex',
}));

vi.mock('../../codex/codexAppServerProcessRegistry', () => ({
  isOwnedCodexAppServerProcess: mockIsOwnedCodexAppServerProcess,
}));

vi.mock('../../utils/logger', () => ({
  logger: {
    warn: vi.fn(),
  },
}));

import {
  getExternalGlobalCodexRuntimeState,
  isCodexRuntimeStateOwnedByUserEditors,
} from '../../codex/codexAdapter/processState';

const originalPlatform = process.platform;

function mockPsOutput(stdout: string): void {
  mockExecFile.mockImplementation(
    (_file, _args, callback: (error: Error | null, result: unknown) => void) => {
      callback(null, { stdout, stderr: '' });
    },
  );
}

describe('Codex process state', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true });
    mockIsOwnedCodexAppServerProcess.mockReturnValue(false);
    mockReadFile.mockResolvedValue('');
  });

  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true });
  });

  it('treats common Linux IDE processes as blockers for global Codex auth writes', async () => {
    Object.defineProperty(process, 'platform', { value: 'linux', configurable: true });
    mockPsOutput(
      [
        '100 1 10 /usr/bin/code --unity-launch',
        '101 1 10 /opt/Cursor/cursor --no-sandbox',
        '102 1 10 /usr/bin/windsurf --new-window',
      ].join('\n'),
    );

    const state = await getExternalGlobalCodexRuntimeState({
      globalCodexHomePath: '/home/test/.codex',
    });

    expect(state.isBusy).toBe(true);
    expect(state.blockers).toHaveLength(3);
    expect(state.blockers.map((blocker) => blocker.kind)).toEqual(['editor', 'editor', 'editor']);
  });

  it('treats Linux extension host and AI agent commands as blockers', async () => {
    Object.defineProperty(process, 'platform', { value: 'linux', configurable: true });
    mockPsOutput(
      [
        '110 1 10 /usr/share/code/resources/app/out/bootstrap-fork --type=extensionHost',
        '111 1 10 /usr/bin/node /home/test/.vscode/extensions/github.copilot-chat/copilot-agent.js',
      ].join('\n'),
    );

    const state = await getExternalGlobalCodexRuntimeState({
      globalCodexHomePath: '/home/test/.codex',
    });

    expect(state.isBusy).toBe(true);
    expect(state.blockers.map((blocker) => blocker.kind)).toEqual(['ai-agent', 'ai-agent']);
  });

  it('keeps Linux QuotaWing temporary Codex app-server processes out of blockers', async () => {
    Object.defineProperty(process, 'platform', { value: 'linux', configurable: true });
    mockPsOutput('120 1 10 /usr/bin/codex app-server');
    mockReadFile.mockResolvedValue(
      `CODEX_HOME=${path.join(os.tmpdir(), 'quotawing-probe-test')}\0`,
    );

    const state = await getExternalGlobalCodexRuntimeState({
      globalCodexHomePath: '/home/test/.codex',
    });

    expect(state.isBusy).toBe(false);
    expect(state.blockers).toEqual([]);
  });

  it('Uygulama tarafından başlatılan app-server alt süreç ağacını engelleyici saymaz', async () => {
    mockPsOutput(
      [
        '119 1 11 /usr/bin/node /opt/quotawing/probe-runner.js',
        '120 119 10 /opt/quotawing/bin/codex app-server',
        '121 120 9 /opt/quotawing/bin/codex app-server --transport stdio',
        '122 121 8 /opt/quotawing/bin/codex app-server worker',
      ].join('\n'),
    );
    mockIsOwnedCodexAppServerProcess.mockImplementation((pid: number) => pid === 119);
    mockReadFile.mockResolvedValue('CODEX_HOME=/home/test/.codex\0');

    const state = await getExternalGlobalCodexRuntimeState({
      globalCodexHomePath: '/home/test/.codex',
    });

    expect(state.isBusy).toBe(false);
    expect(state.blockers).toEqual([]);
  });

  it('keeps Linux global Codex app-server processes as blockers', async () => {
    Object.defineProperty(process, 'platform', { value: 'linux', configurable: true });
    mockPsOutput('130 1 10 /usr/bin/codex app-server');
    mockReadFile.mockResolvedValue('CODEX_HOME=/home/test/.codex\0');

    const state = await getExternalGlobalCodexRuntimeState({
      globalCodexHomePath: '/home/test/.codex',
    });

    expect(state.isBusy).toBe(true);
    expect(state.blockers).toEqual([
      expect.objectContaining({
        pid: 130,
        kind: 'global',
        codexHome: '/home/test/.codex',
      }),
    ]);
  });

  it('parses Windows process CreationDate into startedAt', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
    mockPsOutput(
      [
        [
          '200',
          '20',
          '1700000000000',
          'C:\\Users\\test\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe --type=extensionHost openai.chatgpt',
        ].join('\t'),
      ].join('\n'),
    );

    const state = await getExternalGlobalCodexRuntimeState({
      globalCodexHomePath: '/home/test/.codex',
    });

    expect(state.isBusy).toBe(true);
    expect(state.blockers).toEqual([
      expect.objectContaining({
        pid: 200,
        ppid: 20,
        startedAt: 1_700_000_000_000,
        command:
          'C:\\Users\\test\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe --type=extensionHost openai.chatgpt',
      }),
    ]);
  });

  it('keeps Windows startedAt null when CreationDate is missing or invalid', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
    mockPsOutput(
      [
        [
          '201',
          '20',
          '',
          'C:\\Users\\test\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe --type=extensionHost openai.chatgpt',
        ].join('\t'),
      ].join('\n'),
    );

    const state = await getExternalGlobalCodexRuntimeState({
      globalCodexHomePath: '/home/test/.codex',
    });

    expect(state.blockers[0]).toEqual(
      expect.objectContaining({
        pid: 201,
        startedAt: null,
      }),
    );
  });

  it('süreç envanteri okunamazsa auth yazımını fail-closed engeller', async () => {
    mockExecFile.mockImplementation(
      (_file, _args, callback: (error: Error | null, result?: unknown) => void) => {
        callback(new Error('process inspection failed'));
      },
    );

    await expect(getExternalGlobalCodexRuntimeState()).resolves.toEqual({
      isBusy: true,
      blockers: [],
      inspectionFailed: true,
    });
  });

  it('yalnız kullanıcı editörü ağacındaki global app-server sürecini güvenli kabul eder', () => {
    const editor = {
      pid: 300,
      ppid: 1,
      startedAt: 1,
      command: '/usr/bin/code',
      codexHome: null,
      kind: 'editor' as const,
    };
    const appServer = {
      pid: 301,
      ppid: 300,
      startedAt: 2,
      command: '/usr/bin/codex app-server',
      codexHome: '/home/test/.codex',
      kind: 'global' as const,
    };

    expect(
      isCodexRuntimeStateOwnedByUserEditors({
        isBusy: true,
        blockers: [editor, appServer],
        inspectionFailed: false,
      }),
    ).toBe(true);
    expect(
      isCodexRuntimeStateOwnedByUserEditors({
        isBusy: true,
        blockers: [{ ...appServer, ppid: 1 }],
        inspectionFailed: false,
      }),
    ).toBe(false);
    expect(
      isCodexRuntimeStateOwnedByUserEditors({
        isBusy: true,
        blockers: [{ ...appServer, kind: 'unknown' }],
        inspectionFailed: false,
      }),
    ).toBe(false);
  });

  it('kullanıcı editörü ağacındaki Codex ajan alt süreçlerini güvenli kabul eder', () => {
    const editor = {
      pid: 400,
      ppid: 1,
      startedAt: 1,
      command: '/usr/bin/code',
      codexHome: null,
      kind: 'editor' as const,
    };
    const extensionHost = {
      pid: 401,
      ppid: 400,
      startedAt: 2,
      command: '/usr/share/code/resources/app/out/bootstrap-fork --type=extensionHost',
      codexHome: null,
      kind: 'ai-agent' as const,
    };
    const codexAgent = {
      pid: 402,
      ppid: 401,
      startedAt: 3,
      command: '/usr/bin/codex app-server',
      codexHome: '/home/test/.codex',
      kind: 'global' as const,
    };

    expect(
      isCodexRuntimeStateOwnedByUserEditors({
        isBusy: true,
        blockers: [editor, extensionHost, codexAgent],
        inspectionFailed: false,
      }),
    ).toBe(true);
    expect(
      isCodexRuntimeStateOwnedByUserEditors({
        isBusy: true,
        blockers: [
          { ...extensionHost, ppid: 1 },
          { ...codexAgent, ppid: 401 },
        ],
        inspectionFailed: false,
      }),
    ).toBe(false);
  });
});
