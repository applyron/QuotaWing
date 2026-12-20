import { describe, expect, it } from 'vitest';

import { getCodexHealthState } from '../../codex/codexHealth';
import type { CodexAccountRecord } from '../../codex/types';

function createAccount(state: 'ready' | 'requires_login'): CodexAccountRecord {
  return {
    id: 'record-1',
    email: 'codex@example.com',
    label: null,
    accountId: 'acct-codex',
    authMode: 'chatgpt',
    workspace: null,
    isActive: false,
    sortOrder: 1,
    createdAt: 1,
    updatedAt: 1,
    lastRefreshedAt: 1,
    snapshot: {
      session: {
        state,
        accountType: state === 'ready' ? 'chatgpt' : null,
        authMode: 'chatgpt',
        email: 'codex@example.com',
        planType: 'plus',
        requiresOpenaiAuth: state !== 'ready',
        serviceTier: null,
        agentMode: null,
        lastUpdatedAt: 1,
      },
      quota: {
        limitId: 'codex',
        limitName: null,
        planType: 'plus',
        primary: {
          usedPercent: 99,
          resetsAt: null,
          windowDurationMins: 300,
        },
        secondary: null,
        credits: null,
      },
      quotaByLimitId: null,
      lastUpdatedAt: 1,
    },
  };
}

describe('Codex health state', () => {
  it('prioritizes sign-in required state over stale quota pressure', () => {
    expect(getCodexHealthState(createAccount('requires_login'))).toBe('attention');
  });

  it('still marks signed-in high-usage accounts as limited', () => {
    expect(getCodexHealthState(createAccount('ready'), 1000)).toBe('limited');
  });
});
