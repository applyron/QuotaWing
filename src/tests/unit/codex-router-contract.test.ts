import { describe, expect, it } from 'vitest';
import { codexRouter } from '../../ipc/codex/router';

const ALLOWED_CODEX_OPERATIONS = [
  'getCurrentStatus',
  'refreshCurrentStatus',
  'listCodexAccounts',
  'startCodexLogin',
  'startCodexDeviceCodeLogin',
  'completeCodexLogin',
  'cancelCodexLogin',
  'refreshCodexAccount',
  'refreshAllCodexAccounts',
  'activateCodexAccount',
  'getCodexActivationStatus',
  'resolveCodexAccountSwitchRecovery',
  'deleteCodexAccount',
  'setCodexAccountPriority',
] as const;

describe('managed IDE router contract', () => {
  it('exposes exactly the allowed Codex account operations', () => {
    expect(Object.keys(codexRouter).sort()).toEqual([...ALLOWED_CODEX_OPERATIONS].sort());
  });
});
