import { describe, expect, it } from 'vitest';
import {
  diffCodexExternalProcessSnapshots,
  summarizeCodexExternalProcess,
  type ObservedCodexExternalProcess,
} from '@/codex/codexExternalProcessObserver';

describe('Codex external process observer', () => {
  it('summarizes terminal Codex CLI processes without storing raw prompt text', () => {
    const snapshot = summarizeCodexExternalProcess({
      pid: 123,
      ppid: 10,
      startedAt: 1000,
      command: '/usr/bin/codex compact "secret project prompt"',
      codexHome: null,
    });

    expect(snapshot.kind).toBe('terminal-cli');
    expect(snapshot.executable).toBe('codex');
    expect(snapshot.commandMarkers).toContain('compact');
    expect(snapshot.commandHash).toBeTruthy();
    expect(JSON.stringify(snapshot)).not.toContain('secret project prompt');
  });

  it('classifies external app-server processes by Codex home without raw tokens', () => {
    const snapshot = summarizeCodexExternalProcess({
      pid: 124,
      ppid: 10,
      startedAt: 1000,
      command: '/usr/bin/codex app-server',
      codexHome: '/home/test/.codex',
    });

    expect(snapshot.kind).toBe('external-app-server');
    expect(snapshot.codexHome).toBe('/home/test/.codex');
    expect(snapshot.codexHomeKind).toBe('custom');
    expect(snapshot.commandMarkers).toContain('app-server');
  });

  it('diffs started and exited processes by stable snapshot key', () => {
    const firstProcess: ObservedCodexExternalProcess = {
      pid: 123,
      ppid: 10,
      startedAt: 1000,
      command: '/usr/bin/codex',
      codexHome: null,
    };
    const secondProcess: ObservedCodexExternalProcess = {
      pid: 124,
      ppid: 10,
      startedAt: 2000,
      command: '/usr/bin/codex app-server',
      codexHome: '/home/test/.codex',
    };
    const first = summarizeCodexExternalProcess(firstProcess);
    const second = summarizeCodexExternalProcess(secondProcess);

    const diff = diffCodexExternalProcessSnapshots(
      new Map([[first.key, first]]),
      new Map([[second.key, second]]),
    );

    expect(diff.started).toEqual([second]);
    expect(diff.exited).toEqual([first]);
  });
});
