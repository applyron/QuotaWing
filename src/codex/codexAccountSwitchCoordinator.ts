import { CodexAccountStore } from './codexAccountStore';
import { CodexAdapter } from './codexAdapter';
import {
  CODEX_AUTH_OPERATION_LOCK_TIMEOUT,
  runWithCodexAuthOperationLock,
} from './codexAuthOperationLock';
import { CODEX_SWITCH_LOCK_TIMEOUT, runWithCodexSwitchLock } from './codexSwitchLock';
import {
  getExternalGlobalCodexRuntimeState,
  isCodexRuntimeStateOwnedByUserEditors,
} from './codexAdapter/processState';
import {
  readPendingCodexActivation,
  writePendingCodexActivation,
} from './codexAdapter/pendingActivation';
import {
  readCodexSwitchTransaction,
  writeCodexSwitchTransaction,
} from './codexStore/switchTransactionRepository';
import { logger } from '../utils/logger';
import { CodexAccountSwitchResultCodeSchema } from './schemas';
import { z } from 'zod';
import type {
  CodexAccountBridgeSnapshot,
  CodexAccountRecord,
  CodexAccountSwitchResultCode,
  CodexPendingRuntimeApply,
} from './types';

interface CodexAccountSwitchRequest {
  schemaVersion: 1;
  transactionId: string;
  targetAccountRef: string;
  expectedActiveAccountRef: string | null;
  source: 'manager';
  requestedAt: string;
}

interface CoordinatorDependencies {
  getAccount(id: string): Promise<CodexAccountRecord | null>;
  getActiveAccount(): Promise<CodexAccountRecord | null>;
  activateAccount(
    id: string,
    options: { transaction: { transactionId: string; expectedActiveAccountId: string | null } },
  ): Promise<{ deferredUntilIdeRestart: boolean }>;
  reconcileVerifiedAccount?(id: string, expected: string | null): Promise<void>;
  verifyActiveAccountReady(id: string): Promise<unknown>;
  inspectExternalProcesses(): ReturnType<typeof getExternalGlobalCodexRuntimeState>;
  readPending(): Promise<CodexPendingRuntimeApply | null>;
  writePending(value: CodexPendingRuntimeApply | null): Promise<void>;
  readCompletedTransaction(
    transactionId: string,
  ): Promise<{ targetAccountRef: string; result: CodexAccountSwitchCoordinatorResult } | null>;
  writeCompletedTransaction(input: {
    transactionId: string;
    targetAccountRef: string;
    result: CodexAccountSwitchCoordinatorResult;
  }): Promise<void>;
  now(): number;
}

export interface CodexAccountSwitchCoordinatorResult {
  code: CodexAccountSwitchResultCode;
}

type CodexSwitchRecoveryOutcome =
  'cleared' | 'not_required' | 'switch_in_progress' | 'no_active_account' | 'verification_failed';

export interface CodexSwitchRecoveryResult {
  outcome: CodexSwitchRecoveryOutcome;
  clearedTransactionId: string | null;
  activeAccountRef: string | null;
  snapshot: CodexAccountBridgeSnapshot;
}

interface ActiveOperation {
  transactionId: string;
  targetAccountRef: string;
  promise: Promise<CodexAccountSwitchCoordinatorResult>;
}

const MAX_REPLAY_RESULTS = 128;
const TERMINAL_SNAPSHOT_TTL_MS = 60_000;
// Biri yürüyen, ikisi sırada. Bunun ötesi birikmedir: bekleyen istek sırası
// geldiğinde zaten bayat bir aktif hesap önkoşuluyla değerlendirilecektir.
const MAX_IN_FLIGHT_SWITCHES = 3;

function isCodexOperationLockTimeout(error: unknown): boolean {
  const message = error instanceof Error ? error.message : '';
  return message === CODEX_AUTH_OPERATION_LOCK_TIMEOUT || message === CODEX_SWITCH_LOCK_TIMEOUT;
}

function resultFromError(error: unknown): CodexAccountSwitchResultCode {
  const code = error instanceof Error ? error.message : '';
  if (code === 'CODEX_EXTERNAL_PROCESS_BLOCKED') return 'external_process';
  if (
    code.includes('IDENTITY_MISMATCH') ||
    code.includes('PROBE_FAILED') ||
    // Staging rejected the file before the atomic rename.
    code === 'CODEX_GLOBAL_AUTH_STALE_TARGET' ||
    code === 'CODEX_GLOBAL_AUTH_TARGET_UNUSABLE' ||
    code === 'CODEX_STORED_AUTH_REQUIRES_LOGIN' ||
    code === 'CODEX_AUTH_FILE_NOT_FOUND' ||
    code === 'CODEX_GLOBAL_AUTH_REQUIRES_LOGIN'
  ) {
    return 'verification_failed';
  }
  if (code === 'CODEX_ACCOUNT_NOT_FOUND') return 'account_not_found';
  return 'state_uncertain';
}

export class CodexAccountSwitchCoordinator {
  private readonly inFlight = new Map<string, ActiveOperation>();
  private readonly replayResults = new Map<
    string,
    { targetAccountRef: string; result: CodexAccountSwitchCoordinatorResult }
  >();
  private snapshot: CodexAccountBridgeSnapshot;

  constructor(private readonly dependencies: CoordinatorDependencies) {
    this.snapshot = {
      state: 'idle',
      transactionId: null,
      source: null,
      targetAccountRef: null,
      reasonCode: null,
      updatedAt: dependencies.now(),
    };
  }

  static createDefault(adapter: CodexAdapter): CodexAccountSwitchCoordinator {
    return new CodexAccountSwitchCoordinator({
      getAccount: (id) => CodexAccountStore.getAccount(id),
      getActiveAccount: () => CodexAccountStore.getActiveAccount(),
      activateAccount: (id, options) => adapter.activateAccount(id, options),
      reconcileVerifiedAccount: (id, expected) =>
        CodexAccountStore.setActiveIfCurrentMatches(id, expected, {
          operationType: 'repair',
          reason: 'verified_switch_recovery',
        }),
      verifyActiveAccountReady: (id) => adapter.verifyActiveAccountReady(id),
      inspectExternalProcesses: () => getExternalGlobalCodexRuntimeState(),
      readPending: () => readPendingCodexActivation(),
      writePending: (value) => writePendingCodexActivation(value),
      readCompletedTransaction: async (transactionId) => {
        const stored = readCodexSwitchTransaction(transactionId);
        const result = z
          .object({ code: CodexAccountSwitchResultCodeSchema })
          .safeParse(stored?.result);
        return stored
          ? {
              targetAccountRef: stored.targetAccountRef,
              // Corrupt replay data is uncertainty, never permission to repeat auth writes.
              result: result.success ? result.data : { code: 'state_uncertain' },
            }
          : null;
      },
      writeCompletedTransaction: async (input) =>
        writeCodexSwitchTransaction({ ...input, now: Date.now() }),
      now: Date.now,
    });
  }

  async initialize(): Promise<void> {
    const pending = await this.dependencies.readPending();
    if (!pending) return;
    this.updateSnapshot({
      state: 'recovery_required',
      transactionId: pending.transactionId ?? null,
      source: pending.source ?? null,
      targetAccountRef: pending.recordId,
      reasonCode: 'state_uncertain',
    });
  }

  /**
   * `completed` ve `blocked` birer işlem sonucudur, kalıcı sistem durumu değil.
   * Kullanıcı yüzeyinde süresiz asılı kalırlarsa, çoktan bitmiş bir işlemin
   * sonucu kalıcı bir arıza gibi okunur. Yalnız gerçek müdahale isteyen
   * `recovery_required` kalıcıdır.
   */
  getSnapshot(): CodexAccountBridgeSnapshot {
    if (
      (this.snapshot.state === 'completed' || this.snapshot.state === 'blocked') &&
      this.dependencies.now() - this.snapshot.updatedAt >= TERMINAL_SNAPSHOT_TTL_MS
    ) {
      this.snapshot = {
        state: 'idle',
        transactionId: null,
        source: null,
        targetAccountRef: null,
        reasonCode: null,
        updatedAt: this.dependencies.now(),
      };
    }
    return structuredClone(this.snapshot);
  }

  async observeTransaction(
    accountId: string,
    transactionId: string,
  ): Promise<
    | { state: 'pending' | 'unknown' }
    | { state: 'settled'; result: CodexAccountSwitchCoordinatorResult }
  > {
    const readMemory = () => {
      const operation = this.inFlight.get(transactionId);
      if (operation) {
        return operation.targetAccountRef === accountId
          ? ({ state: 'pending' } as const)
          : ({ state: 'settled', result: { code: 'state_uncertain' } } as const);
      }
      const replay = this.replayResults.get(transactionId);
      if (!replay) return null;
      return {
        state: 'settled' as const,
        result:
          replay.targetAccountRef === accountId
            ? structuredClone(replay.result)
            : { code: 'state_uncertain' as const },
      };
    };
    const memory = readMemory();
    if (memory) return memory;
    const completed = await this.dependencies.readCompletedTransaction(transactionId);
    const pending = await this.dependencies.readPending();
    // Admission/completion may have changed while storage was being read.
    const latest = readMemory();
    if (latest) return latest;
    if (pending?.transactionId === transactionId) {
      return { state: 'settled', result: { code: 'state_uncertain' } };
    }
    if (completed) {
      return {
        state: 'settled',
        result:
          completed.targetAccountRef === accountId
            ? structuredClone(completed.result)
            : { code: 'state_uncertain' },
      };
    }
    return { state: 'unknown' };
  }

  async switchFromManager(
    accountId: string,
    transactionId: string,
    expectedActiveAccountRef?: string | null,
  ): Promise<CodexAccountSwitchCoordinatorResult> {
    const active =
      typeof expectedActiveAccountRef === 'undefined'
        ? await this.dependencies.getActiveAccount()
        : null;
    return this.switch({
      schemaVersion: 1,
      transactionId,
      targetAccountRef: accountId,
      expectedActiveAccountRef: expectedActiveAccountRef ?? active?.id ?? null,
      source: 'manager',
      requestedAt: new Date(this.dependencies.now()).toISOString(),
    });
  }

  switch(request: CodexAccountSwitchRequest): Promise<CodexAccountSwitchCoordinatorResult> {
    const replay = this.replayResults.get(request.transactionId);
    if (replay) {
      return Promise.resolve(
        replay.targetAccountRef === request.targetAccountRef
          ? structuredClone(replay.result)
          : this.conflictResult(request.transactionId, 'state_uncertain'),
      );
    }
    const inFlight = this.inFlight.get(request.transactionId);
    if (inFlight) {
      return inFlight.targetAccountRef === request.targetAccountRef
        ? inFlight.promise
        : Promise.resolve(this.conflictResult(request.transactionId, 'state_uncertain'));
    }
    // Süren bir geçiş yeni isteği düşürmez: istek geçiş kilidinde sıraya girer ve
    // sırası gelince güncel duruma göre değerlendirilir. Sıra yalnız birikme
    // olmasın diye sınırlı tutulur.
    if (this.inFlight.size >= MAX_IN_FLIGHT_SWITCHES) {
      return Promise.resolve(this.conflictResult(request.transactionId, 'switch_in_progress'));
    }

    const promise = runWithCodexAuthOperationLock(() =>
      runWithCodexSwitchLock(async () => {
        const pending = await this.dependencies.readPending();
        if (pending) {
          this.updateSnapshot({
            state: 'recovery_required',
            transactionId: pending.transactionId ?? null,
            source: pending.source ?? request.source,
            targetAccountRef: pending.recordId,
            reasonCode: 'state_uncertain',
          });
          const blocked = this.conflictResult(request.transactionId, 'state_uncertain');
          if (pending.transactionId !== request.transactionId)
            await this.rememberResult(request, blocked);
          return blocked;
        }
        try {
          const result = await this.execute(request);
          await this.rememberResult(request, result);
          if (result.code === 'completed' || result.code === 'rolled_back') {
            await this.clearPendingIfOwned(request.transactionId);
          }
          return result;
        } catch (error) {
          this.replayResults.delete(request.transactionId);
          const unresolved = await this.dependencies.readPending().catch(() => undefined);
          if (unresolved === undefined || unresolved?.transactionId === request.transactionId) {
            this.finishSnapshot(request, { code: 'state_uncertain' }, 'recovery_required');
          }
          throw error;
        }
      }),
    ).then(
      (result) => result,
      (error: unknown) => {
        // Kilit zamanında alınamadıysa istek hiç başlamamıştır: auth dosyasına
        // dokunulmamış, pending yazılmamıştır. Bu bir arıza değil, süren başka
        // bir işlemdir; çağırana anlaşılır bir sonuç olarak döner.
        if (isCodexOperationLockTimeout(error)) {
          logger.warn('Codex hesap geçişi kilidi zamanında alınamadı', {
            transactionId: request.transactionId,
            source: request.source,
          });
          return this.conflictResult(request.transactionId, 'switch_in_progress');
        }
        throw error;
      },
    );
    const entry: ActiveOperation = {
      transactionId: request.transactionId,
      targetAccountRef: request.targetAccountRef,
      promise,
    };
    this.inFlight.set(request.transactionId, entry);
    const forget = () => {
      if (this.inFlight.get(request.transactionId) === entry) {
        this.inFlight.delete(request.transactionId);
      }
    };
    void promise.then(forget, forget);
    return promise;
  }

  /**
   * Yarım kalmış bir geçişin geride bıraktığı kalıcı `pendingActivation` kaydını,
   * gerçek çalışma zamanı kimliği doğrulandıktan sonra temizler. Bu kayıt
   * temizlenmediği sürece `execute` her yeni geçişi `state_uncertain` ile
   * reddettiği için hesap değişimi kalıcı olarak kilitli kalır.
   */
  resolveRecovery(): Promise<CodexSwitchRecoveryResult> {
    if (this.inFlight.size > 0) {
      return Promise.resolve(this.recoveryOutcome('switch_in_progress', null, null));
    }
    return runWithCodexAuthOperationLock(() =>
      runWithCodexSwitchLock(() => this.executeRecovery()),
    ).catch((error: unknown) => {
      if (isCodexOperationLockTimeout(error)) {
        return this.recoveryOutcome('switch_in_progress', null, null);
      }
      throw error;
    });
  }

  private async executeRecovery(): Promise<CodexSwitchRecoveryResult> {
    const pending = await this.dependencies.readPending();
    if (!pending) {
      this.updateSnapshot({
        state: 'idle',
        transactionId: null,
        source: null,
        targetAccountRef: null,
        reasonCode: null,
      });
      return this.recoveryOutcome('not_required', null, null);
    }

    const active = await this.dependencies.getActiveAccount();
    let verifiedId = active?.id ?? null;
    try {
      if (!active) throw new Error('CODEX_NO_ACTIVE_ACCOUNT');
      await this.dependencies.verifyActiveAccountReady(active.id);
    } catch {
      // A crash can separate the global file rename from the SQLite update.
      // Reconcile only a verified participant. Never rewrite global auth here.
      const candidate =
        pending.recordId === verifiedId ? pending.expectedActiveAccountId : pending.recordId;
      if (!candidate || !this.dependencies.reconcileVerifiedAccount) {
        return this.recoveryOutcome(
          active ? 'verification_failed' : 'no_active_account',
          null,
          verifiedId,
        );
      }
      try {
        await this.dependencies.verifyActiveAccountReady(candidate);
        await this.dependencies.reconcileVerifiedAccount(candidate, verifiedId);
        verifiedId = candidate;
      } catch {
        return this.recoveryOutcome('verification_failed', null, verifiedId);
      }
    }
    if (
      pending.transactionId &&
      !(await this.dependencies.readCompletedTransaction(pending.transactionId))
    ) {
      const targetAccountRef =
        pending.coordinationPhase === 'rolling_back'
          ? pending.expectedActiveAccountId
          : pending.recordId;
      await this.dependencies.writeCompletedTransaction({
        transactionId: pending.transactionId,
        targetAccountRef: targetAccountRef ?? pending.recordId,
        result: { code: 'state_uncertain' },
      });
    }
    await this.dependencies.writePending(null);
    this.updateSnapshot({
      state: 'idle',
      transactionId: null,
      source: null,
      targetAccountRef: null,
      reasonCode: null,
    });
    return this.recoveryOutcome('cleared', pending.transactionId ?? null, verifiedId);
  }

  private recoveryOutcome(
    outcome: CodexSwitchRecoveryOutcome,
    clearedTransactionId: string | null,
    activeAccountRef: string | null,
  ): CodexSwitchRecoveryResult {
    return {
      outcome,
      clearedTransactionId: outcome === 'cleared' ? clearedTransactionId : null,
      activeAccountRef,
      snapshot: this.getSnapshot(),
    };
  }

  private async execute(
    request: CodexAccountSwitchRequest,
  ): Promise<CodexAccountSwitchCoordinatorResult> {
    const { transactionId, targetAccountRef } = request;

    // Bellekteki replay haritası uygulama yeniden başladığında boşalır; kalıcı
    // kayıt sayesinde aynı transaction kimliği ikinci kez gerçek bir geçişe
    // dönüşmez.
    const completed = await this.dependencies.readCompletedTransaction(transactionId);
    if (completed) {
      return completed.targetAccountRef === targetAccountRef
        ? structuredClone(completed.result)
        : this.conflictResult(transactionId, 'state_uncertain');
    }

    const target = await this.dependencies.getAccount(targetAccountRef);
    if (!target) return this.conflictResult(transactionId, 'account_not_found');

    this.updateSnapshot({
      state: 'preparing',
      transactionId,
      source: request.source,
      targetAccountRef,
      reasonCode: null,
    });

    const processState = await this.dependencies.inspectExternalProcesses();
    // Kullanıcının kendi editör pencereleri manuel geçişi engellemez; bilinmeyen
    // veya kullanıcı editörü dışında kalan Codex süreçleri fail-closed davranır.
    const processesAreOurs = isCodexRuntimeStateOwnedByUserEditors(processState);
    if (processState.inspectionFailed || (processState.isBusy && !processesAreOurs)) {
      logger.warn('CODEX_EXTERNAL_PROCESS_BLOCKED', {
        inspectionFailed: processState.inspectionFailed,
        processes: processState.blockers.map(({ pid, ppid, kind }) => ({ pid, ppid, kind })),
      });
      const result = { code: 'external_process' as const };
      this.finishSnapshot(request, result, 'blocked');
      return result;
    }

    const previous = await this.dependencies.getActiveAccount();
    if (
      request.expectedActiveAccountRef !== (previous?.id ?? null) ||
      target.isActive !== (previous?.id === targetAccountRef)
    ) {
      const result = { code: 'state_uncertain' as const };
      this.finishSnapshot(request, result, 'blocked');
      return result;
    }

    if (target.isActive) {
      try {
        await this.dependencies.verifyActiveAccountReady(targetAccountRef);
        const result = { code: 'already_applied' as const };
        this.finishSnapshot(request, result, 'completed');
        return result;
      } catch {
        const result = { code: 'verification_failed' as const };
        this.finishSnapshot(request, result, 'blocked');
        return result;
      }
    }

    const pending: CodexPendingRuntimeApply = {
      runtimeId: 'global-local',
      recordId: targetAccountRef,
      requestedAt: this.dependencies.now(),
      expectedActiveAccountId: previous?.id ?? null,
      transactionId,
      coordinationPhase: 'committing',
      source: request.source,
    };
    await this.dependencies.writePending(pending);
    let committed = false;
    try {
      this.updateSnapshot({ state: 'switching' });
      const activation = await this.dependencies.activateAccount(targetAccountRef, {
        transaction: { transactionId, expectedActiveAccountId: previous?.id ?? null },
      });
      if (activation.deferredUntilIdeRestart) throw new Error('CODEX_EXTERNAL_PROCESS_BLOCKED');
      committed = true;

      await this.dependencies.writePending({ ...pending, coordinationPhase: 'verifying' });
      this.updateSnapshot({ state: 'verifying' });
      await this.dependencies.verifyActiveAccountReady(targetAccountRef);
      const result = { code: 'completed' as const };
      this.finishSnapshot(request, result, 'completed');
      return result;
    } catch (error) {
      const failureCode = resultFromError(error);
      if (!committed) {
        // A rejection is not proof that the adapter failed before its first write.
        const current = await this.dependencies.getActiveAccount();
        if (failureCode === 'state_uncertain' || current?.id !== previous?.id) {
          await this.markRecoveryRequired(request, targetAccountRef);
          return this.recoveryResult(request, 'state_uncertain');
        }
        await this.clearPendingIfOwned(transactionId);
        const result = { code: failureCode };
        this.finishSnapshot(request, result, 'blocked');
        return result;
      }
      return this.rollbackCommittedSwitch(request, previous);
    }
  }

  private async rollbackCommittedSwitch(
    request: CodexAccountSwitchRequest,
    previous: CodexAccountRecord | null,
  ): Promise<CodexAccountSwitchCoordinatorResult> {
    if (!previous) {
      await this.markRecoveryRequired(request, request.targetAccountRef);
      return this.recoveryResult(request, 'rollback_failed');
    }

    this.updateSnapshot({ state: 'rolling_back' });
    await this.dependencies.writePending({
      runtimeId: 'global-local',
      recordId: previous.id,
      requestedAt: this.dependencies.now(),
      expectedActiveAccountId: request.targetAccountRef,
      transactionId: request.transactionId,
      coordinationPhase: 'rolling_back',
      source: request.source,
    });
    try {
      const activation = await this.dependencies.activateAccount(previous.id, {
        transaction: {
          transactionId: request.transactionId,
          expectedActiveAccountId: request.targetAccountRef,
        },
      });
      if (activation.deferredUntilIdeRestart) throw new Error('CODEX_ROLLBACK_DEFERRED');
      await this.dependencies.verifyActiveAccountReady(previous.id);
      const result = { code: 'rolled_back' as const };
      this.finishSnapshot(request, result, 'completed');
      return result;
    } catch {
      await this.markRecoveryRequired(request, previous.id);
      return this.recoveryResult(request, 'rollback_failed');
    }
  }

  private async markRecoveryRequired(
    request: CodexAccountSwitchRequest,
    recordId: string,
  ): Promise<void> {
    await this.dependencies.writePending({
      runtimeId: 'global-local',
      expectedActiveAccountId:
        recordId === request.targetAccountRef
          ? request.expectedActiveAccountRef
          : request.targetAccountRef,
      recordId,
      requestedAt: this.dependencies.now(),
      transactionId: request.transactionId,
      coordinationPhase: 'recovery_required',
      source: request.source,
    });
  }

  private recoveryResult(
    request: CodexAccountSwitchRequest,
    code: 'rollback_failed' | 'state_uncertain',
  ): CodexAccountSwitchCoordinatorResult {
    const result = { code };
    this.finishSnapshot(request, result, 'recovery_required');
    return result;
  }

  private conflictResult(
    _transactionId: string,
    code: 'switch_in_progress' | 'account_not_found' | 'state_uncertain',
  ): CodexAccountSwitchCoordinatorResult {
    return { code };
  }

  private finishSnapshot(
    request: CodexAccountSwitchRequest,
    result: CodexAccountSwitchCoordinatorResult,
    state: 'blocked' | 'completed' | 'recovery_required',
  ): void {
    this.updateSnapshot({
      state,
      transactionId: request.transactionId,
      source: request.source,
      targetAccountRef: request.targetAccountRef,
      reasonCode: result.code,
    });
  }

  private updateSnapshot(update: Partial<CodexAccountBridgeSnapshot>): void {
    this.snapshot = {
      ...this.snapshot,
      ...update,
      updatedAt: this.dependencies.now(),
    };
  }

  private async clearPendingIfOwned(transactionId: string): Promise<void> {
    const pending = await this.dependencies.readPending();
    if (pending?.transactionId === transactionId) await this.dependencies.writePending(null);
  }

  private async rememberResult(
    request: CodexAccountSwitchRequest,
    result: CodexAccountSwitchCoordinatorResult,
  ): Promise<void> {
    const completed = await this.dependencies.readCompletedTransaction(request.transactionId);
    if (completed) {
      // A conflicting request must not replace the first target/result in either cache.
      this.replayResults.set(request.transactionId, structuredClone(completed));
    } else {
      await this.dependencies.writeCompletedTransaction({
        transactionId: request.transactionId,
        targetAccountRef: request.targetAccountRef,
        result: structuredClone(result),
      });
      this.replayResults.set(request.transactionId, {
        targetAccountRef: request.targetAccountRef,
        result: structuredClone(result),
      });
    }
    while (this.replayResults.size > MAX_REPLAY_RESULTS) {
      const oldest = this.replayResults.keys().next().value;
      if (typeof oldest !== 'string') break;
      this.replayResults.delete(oldest);
    }
  }
}
