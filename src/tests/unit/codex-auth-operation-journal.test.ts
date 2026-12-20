import fs from 'fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { journalDir } = vi.hoisted(() => ({
  journalDir: `${process.env.QUOTAWING_TEST_HOME}/journal`,
}));

vi.mock('@/config/managerBrand', () => ({
  getManagerStorageDir: () => journalDir,
}));

import {
  getCodexAuthOperationJournalPath,
  readCodexAuthOperationJournalEntries,
  recordCodexAuthOperation,
} from '@/codex/codexAuthOperationJournal';
import { getCodexAuthFileHash } from '@/codex/codexGlobalAuthCommit';
import type { CodexAuthFile } from '@/codex/types';

function createAuthFile(): CodexAuthFile {
  return {
    auth_mode: 'chatgpt',
    OPENAI_API_KEY: null,
    tokens: {
      account_id: 'account-1',
      access_token: 'raw-access-token',
      refresh_token: 'raw-refresh-token',
      id_token: 'raw-id-token',
    },
    last_refresh: '2026-06-05T10:00:00.000Z',
  };
}

describe('Codex auth operation journal', () => {
  beforeEach(() => {
    fs.rmSync(journalDir, { recursive: true, force: true });
    fs.mkdirSync(journalDir, { recursive: true });
  });

  afterEach(() => {
    fs.rmSync(journalDir, { recursive: true, force: true });
  });

  it('writes auth operation entries without raw token values', () => {
    const beforeAuth = createAuthFile();
    const afterAuth = {
      ...createAuthFile(),
      tokens: {
        ...createAuthFile().tokens!,
        access_token: 'raw-next-access-token',
        refresh_token: 'raw-next-refresh-token',
      },
    };

    const entry = recordCodexAuthOperation({
      operationId: 'operation-1',
      operationType: 'refresh',
      accountId: 'account-1',
      identityKey: 'account-1',
      beforeAuthFile: beforeAuth,
      afterAuthFile: afterAuth,
      authMtimeMs: 1234,
      startedAt: 100,
      completedAt: 200,
      reason: 'unit-test',
    });

    expect(entry).toMatchObject({
      operationId: 'operation-1',
      operationType: 'refresh',
      outcome: 'success',
      identityKey: entry?.accountIdHash,
      authMtimeMs: 1234,
      startedAt: 100,
      completedAt: 200,
      rollbackAvailable: false,
    });
    expect(entry?.accountIdHash).toBeTruthy();
    expect(entry?.beforeAuthHash).toBeTruthy();
    expect(entry?.afterAuthHash).toBeTruthy();
    expect(entry?.refreshHash).toBeTruthy();
    expect(entry?.beforeAuthHash).toBe(getCodexAuthFileHash(beforeAuth)?.slice(0, 16));

    const content = fs.readFileSync(getCodexAuthOperationJournalPath(), 'utf8');
    expect(content).not.toContain('account-1');
    expect(content).not.toContain('raw-access-token');
    expect(content).not.toContain('raw-refresh-token');
    expect(content).not.toContain('raw-id-token');
    expect(content).not.toContain('raw-next-access-token');
    expect(content).not.toContain('raw-next-refresh-token');
    expect(readCodexAuthOperationJournalEntries()).toHaveLength(1);
  });

  it('records the session state and reason for a snapshot_update entry', () => {
    recordCodexAuthOperation({
      operationType: 'snapshot_update',
      accountId: 'account-1',
      identityKey: 'account-1',
      sessionState: 'requires_login',
      reason: 'quarantine_after_refresh_error',
      errorMessage: 'token_revoked',
    });

    const entries = readCodexAuthOperationJournalEntries();
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      operationType: 'snapshot_update',
      sessionState: 'requires_login',
      reason: 'quarantine_after_refresh_error',
      errorMessage: 'token_revoked',
    });
  });
});
