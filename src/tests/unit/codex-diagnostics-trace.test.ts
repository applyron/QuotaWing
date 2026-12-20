import { diagnostics } from '../../protection/diagnostics';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const { traceState } = vi.hoisted(() => ({
  traceState: { directory: '' },
}));

vi.mock('@/config/managerBrand', () => ({
  getManagerStorageDir: () => traceState.directory,
}));

import {
  getCodexDiagnosticsTraceLogPath,
  hashCodexTraceValue,
  traceCodexDiagnosticEvent,
} from '@/codex/codexDiagnosticsTrace';

describe('Codex diagnostics trace', () => {
  beforeAll(() => {
    traceState.directory = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-diagnostics-trace-'));
  });

  beforeEach(() => {
    fs.rmSync(traceState.directory, { recursive: true, force: true });
    fs.mkdirSync(traceState.directory, { recursive: true });
  });

  afterAll(() => {
    fs.rmSync(traceState.directory, { recursive: true, force: true });
  });

  it('writes JSONL trace events with sensitive values redacted', () => {
    traceCodexDiagnosticEvent({
      source: 'codex-app-server',
      event: 'stderr',
      text: 'Authorization: Bearer access.secret.token refresh_token=rt-secret',
      nested: {
        access_token: 'access-secret',
        value: 'safe',
      },
    });

    const content = fs.readFileSync(getCodexDiagnosticsTraceLogPath(), 'utf8');

    expect(content).toContain('"source":"codex-app-server"');
    expect(content).toContain('"event":"stderr"');
    expect(content).toContain('"value":"safe"');
    expect(content).toContain('[REDACTED]');
    expect(content).not.toContain('access.secret.token');
    expect(content).not.toContain('rt-secret');
    expect(content).not.toContain('access-secret');
  });

  it('creates stable short hashes for correlation without storing raw values', () => {
    expect(hashCodexTraceValue('same-token')).toBe(hashCodexTraceValue('same-token'));
    expect(hashCodexTraceValue('same-token')).not.toBe(hashCodexTraceValue('other-token'));
    expect(hashCodexTraceValue(null)).toBeNull();
  });
});

it('keeps private identifiers and tool input out of diagnostics', () => {
  const secret = 'sensitive-fixture';
  const fields = {
    accountId: secret,
    thread_id: secret,
    project: secret,
    workspace_id: secret,
    loginId: secret,
    taskTitle: secret,
    authPath: '/home/' + secret,
    command: secret,
    line: secret,
    errorMessage: secret,
    projectName: secret,
    details: 'mail ' + secret + '@example.org',
    url: 'https://example.org/' + secret,
    token: secret,
    password: secret,
  };
  traceCodexDiagnosticEvent({ source: 'codex-app-server', event: 'parse_error', ...fields });
  expect(fs.readFileSync(getCodexDiagnosticsTraceLogPath(), 'utf8')).not.toContain(secret);
  const result = diagnostics(
    {
      services: [{ id: 'config', label: secret, message: secret, state: 'ready', updatedAt: 123 }],
      hasErrors: false,
      updatedAt: 123,
    },
    '1.0.0',
  );
  expect(result).toContain('ready');
  expect(result).not.toContain(secret);
});
