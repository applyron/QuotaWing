import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ root: '' }));
vi.mock('../../utils/paths', async (original) => ({
  ...(await original<typeof import('../../utils/paths')>()),
  getCodexDbPath: () => path.join(state.root, 'codex.db'),
}));
vi.mock('../../utils/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

beforeEach(() => {
  vi.resetModules();
  state.root = fs.mkdtempSync(path.join(os.tmpdir(), 'quotawing-switch-replay-'));
});
afterEach(async () => {
  const { closeCodexStore } = await import('../../codex/codexStore/storage');
  closeCodexStore();
  fs.rmSync(state.root, { recursive: true, force: true });
});

describe('persistent switch replay authority', () => {
  it('does not treat corrupt recovery authority as absent or swallow a failed pending write', async () => {
    const { getCodexDbConnection } = await import('../../codex/codexStore/storage');
    const { readPendingCodexActivation, writePendingCodexActivation } =
      await import('../../codex/codexAdapter/pendingActivation');
    const database = getCodexDbConnection().raw;
    database
      .prepare('INSERT INTO codex_settings VALUES (?, ?)')
      .run('codex.pendingActivation', '{broken');
    await expect(readPendingCodexActivation()).rejects.toThrow('CODEX_PENDING_ACTIVATION_INVALID');
    database
      .prepare('UPDATE codex_settings SET value = ? WHERE key = ?')
      .run(JSON.stringify({ invalid: true }), 'codex.pendingActivation');
    await expect(readPendingCodexActivation()).rejects.toThrow('CODEX_PENDING_ACTIVATION_INVALID');
    await writePendingCodexActivation({
      runtimeId: 'global-local',
      recordId: 'target',
      requestedAt: 1,
      transactionId: 'tx-pending',
      coordinationPhase: 'recovery_required',
      source: 'manager',
    });
    await expect(readPendingCodexActivation()).resolves.toMatchObject({
      recordId: 'target',
      transactionId: 'tx-pending',
    });
    database.pragma('query_only = ON');
    await expect(writePendingCodexActivation(null)).rejects.toThrow(
      'CODEX_PENDING_ACTIVATION_STORE_UNAVAILABLE',
    );
    await expect(readPendingCodexActivation()).resolves.toMatchObject({
      transactionId: 'tx-pending',
    });
  });
  it('retains an observed result across a real SQLite connection restart', async () => {
    const repository = await import('../../codex/codexStore/switchTransactionRepository');
    const storage = await import('../../codex/codexStore/storage');
    repository.writeCodexSwitchTransaction({
      transactionId: 'tx-stored',
      targetAccountRef: 'target',
      result: { code: 'completed' },
      now: 1,
    });
    storage.closeCodexStore();
    expect(repository.latestSwitchCompletedAfter('target', 0)).toBe(true);
    expect(repository.latestSwitchCompletedAfter('target', 1)).toBe(false);
    expect(repository.latestSwitchCompletedAfter('other', 0)).toBe(false);
    expect(repository.readCodexSwitchTransaction('tx-stored')).toEqual({
      targetAccountRef: 'target',
      result: { code: 'completed' },
    });
    const { CodexAccountSwitchCoordinator } =
      await import('../../codex/codexAccountSwitchCoordinator');
    const { CodexAdapter } = await import('../../codex/codexAdapter');
    const adapter = new CodexAdapter();
    const activate = vi.spyOn(adapter, 'activateAccount');
    const coordinator = CodexAccountSwitchCoordinator.createDefault(adapter);
    await expect(coordinator.observeTransaction('target', 'tx-stored')).resolves.toEqual({
      state: 'settled',
      result: { code: 'completed' },
    });
    expect(activate).not.toHaveBeenCalled();
    await expect(coordinator.switchFromManager('other', 'tx-stored', null)).resolves.toEqual({
      code: 'state_uncertain',
    });
    await expect(coordinator.observeTransaction('target', 'tx-stored')).resolves.toEqual({
      state: 'settled',
      result: { code: 'completed' },
    });
    expect(repository.readCodexSwitchTransaction('tx-stored')).toEqual({
      targetAccountRef: 'target',
      result: { code: 'completed' },
    });
    expect(activate).not.toHaveBeenCalled();
  });

  it('a corrupt completed row is uncertain, never a missing transaction', async () => {
    const { getCodexDbConnection } = await import('../../codex/codexStore/storage');
    getCodexDbConnection()
      .raw.prepare('INSERT INTO codex_switch_transactions VALUES (?, ?, ?, ?)')
      .run('tx-corrupt', 'target', '{broken', 1);
    const { CodexAccountSwitchCoordinator } =
      await import('../../codex/codexAccountSwitchCoordinator');
    const { CodexAdapter } = await import('../../codex/codexAdapter');
    const adapter = new CodexAdapter();
    const activate = vi.spyOn(adapter, 'activateAccount');
    await expect(
      CodexAccountSwitchCoordinator.createDefault(adapter).observeTransaction(
        'target',
        'tx-corrupt',
      ),
    ).resolves.toEqual({ state: 'settled', result: { code: 'state_uncertain' } });
    expect(activate).not.toHaveBeenCalled();
  });

  it('storage failure cannot be mistaken for absent replay or durable success', async () => {
    const { getCodexDbConnection } = await import('../../codex/codexStore/storage');
    const repository = await import('../../codex/codexStore/switchTransactionRepository');
    getCodexDbConnection().raw.exec('DROP TABLE codex_switch_transactions');
    expect(() => repository.readCodexSwitchTransaction('tx-unavailable')).toThrow(
      'CODEX_SWITCH_TRANSACTION_STORE_UNAVAILABLE',
    );
    expect(() =>
      repository.writeCodexSwitchTransaction({
        transactionId: 'tx-unavailable',
        targetAccountRef: 'target',
        result: { code: 'completed' },
        now: 1,
      }),
    ).toThrow('CODEX_SWITCH_TRANSACTION_STORE_UNAVAILABLE');
  });

  it('a repeated transaction cannot replace the original target or outcome', async () => {
    const repository = await import('../../codex/codexStore/switchTransactionRepository');
    const original = {
      transactionId: 'tx-immutable',
      targetAccountRef: 'target',
      result: { code: 'completed' },
      now: 1,
    };
    repository.writeCodexSwitchTransaction(original);
    repository.writeCodexSwitchTransaction({ ...original, now: 2 });
    expect(() =>
      repository.writeCodexSwitchTransaction({ ...original, targetAccountRef: 'other', now: 3 }),
    ).toThrow('CODEX_SWITCH_TRANSACTION_CONFLICT');
    expect(() =>
      repository.writeCodexSwitchTransaction({
        ...original,
        result: { code: 'state_uncertain' },
        now: 3,
      }),
    ).toThrow('CODEX_SWITCH_TRANSACTION_CONFLICT');
    expect(repository.readCodexSwitchTransaction(original.transactionId)).toEqual({
      targetAccountRef: 'target',
      result: original.result,
    });
  });
});
