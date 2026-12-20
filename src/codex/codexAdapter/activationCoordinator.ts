import { CodexAccountStore } from '../codexAccountStore';
import { logger } from '../../utils/logger';
import { runWithCodexAuthOperationLock } from '../codexAuthOperationLock';
import { runWithCodexSwitchLock } from '../codexSwitchLock';
import { readPendingCodexActivation, writePendingCodexActivation } from './pendingActivation';
import {
  getExternalGlobalCodexRuntimeState,
  isCodexRuntimeStateOwnedByUserEditors,
} from './processState';
import { getRuntimeById } from './runtimeEnvironment';
import type { CodexResolvedRuntimeSelection, CodexRuntimeEnvironment } from './types';
import type {
  CodexAccountApplyResult,
  CodexAccountRecord,
  CodexAuthFile,
  CodexPendingRuntimeApply,
  CodexCurrentStatus,
} from '../types';

interface StoredActivationTarget {
  account: CodexAccountRecord;
  authFile: CodexAuthFile;
}

interface CodexActivationPort {
  resolveRuntimeSelection(): CodexResolvedRuntimeSelection;
  readStoredActivationTarget(id: string): Promise<StoredActivationTarget>;
  readCurrentActiveAccountId(): Promise<string | null>;
  applyValidatedAccount(input: {
    runtime: CodexRuntimeEnvironment;
    account: CodexAccountRecord;
    authFile: CodexAuthFile;
    preservePendingActivation?: boolean;
    deferPostCommitVerification?: boolean;
    expectedActiveAccountId?: string | null;
  }): Promise<CodexAccountApplyResult>;
  verifyActivatedAccount(input: {
    runtime: CodexRuntimeEnvironment;
    account: CodexAccountRecord;
  }): Promise<CodexCurrentStatus>;
  shouldFinalizeAppliedPending(input: {
    pending: CodexPendingRuntimeApply;
    runtime: CodexRuntimeEnvironment;
    blockers: NonNullable<CodexPendingRuntimeApply['blockedProcesses']>;
  }): Promise<boolean>;
  finalizePending(input: {
    pending: CodexPendingRuntimeApply;
    runtime: CodexRuntimeEnvironment;
  }): Promise<void>;
  hasPreviousBlockingProcessStillAlive(input: {
    pending: CodexPendingRuntimeApply;
    blockers: NonNullable<CodexPendingRuntimeApply['blockedProcesses']>;
  }): boolean;
  stagePendingForReload(input: {
    runtime: CodexRuntimeEnvironment;
    pending: CodexPendingRuntimeApply;
    blockers: NonNullable<CodexPendingRuntimeApply['blockedProcesses']>;
  }): Promise<void>;
}

export class CodexActivationCoordinator {
  constructor(private readonly port: CodexActivationPort) {}

  async flushPendingActivationIfSafe(runtime: CodexRuntimeEnvironment | null): Promise<void> {
    if (!runtime?.installation.available || !runtime.authFilePath) {
      return;
    }

    const pending = await readPendingCodexActivation();
    if (!pending || pending.runtimeId !== runtime.id || pending.transactionId) {
      return;
    }

    const runtimeState = await getExternalGlobalCodexRuntimeState({
      globalCodexHomePath: runtime.storagePath,
    });
    if (
      runtimeState.inspectionFailed ||
      (runtimeState.isBusy && !isCodexRuntimeStateOwnedByUserEditors(runtimeState))
    )
      return;
    try {
      if (runtimeState.isBusy) {
        if (pending.appliedAt) {
          if (
            await this.port.shouldFinalizeAppliedPending({
              pending,
              runtime,
              blockers: runtimeState.blockers,
            })
          ) {
            await this.port.finalizePending({ pending, runtime });
          }
          return;
        }

        if (!pending.blockedProcesses?.length) {
          await writePendingCodexActivation({
            ...pending,
            blockedProcesses: runtimeState.blockers,
          });
          return;
        }
        if (
          this.port.hasPreviousBlockingProcessStillAlive({
            pending,
            blockers: runtimeState.blockers,
          })
        ) {
          return;
        }
        await this.port.stagePendingForReload({
          runtime,
          pending,
          blockers: runtimeState.blockers,
        });
        return;
      }

      const target = await this.port.readStoredActivationTarget(pending.recordId);
      await this.port.applyValidatedAccount({
        runtime,
        account: target.account,
        authFile: target.authFile,
        expectedActiveAccountId: pending.expectedActiveAccountId,
      });
    } catch (error) {
      logger.warn('Failed to flush pending Codex account activation', error);
    }
  }

  async activateAccount(
    id: string,
    options?: { transaction?: { transactionId: string; expectedActiveAccountId?: string | null } },
  ): Promise<CodexAccountApplyResult> {
    return runWithCodexAuthOperationLock(() =>
      runWithCodexSwitchLock(() => this.applyStoredAccountToGlobalRuntime(id, options)),
    );
  }

  async verifyActiveAccountReady(id: string): Promise<CodexCurrentStatus> {
    return runWithCodexAuthOperationLock(async () => {
      const selection = this.port.resolveRuntimeSelection();
      const runtime = getRuntimeById(selection, selection.activeRuntimeId);
      const account = await CodexAccountStore.getAccount(id);
      if (!runtime?.installation.available || !account) {
        throw new Error('CODEX_ACTIVATION_AUTH_PROBE_FAILED');
      }
      return this.port.verifyActivatedAccount({ runtime, account });
    });
  }

  private async applyStoredAccountToGlobalRuntime(
    id: string,
    options?: { transaction?: { transactionId: string; expectedActiveAccountId?: string | null } },
  ): Promise<CodexAccountApplyResult> {
    const selection = this.port.resolveRuntimeSelection();
    const runtime = getRuntimeById(selection, selection.activeRuntimeId);
    if (!runtime?.installation.available || !runtime.authFilePath) {
      throw new Error('CODEX_GLOBAL_CLI_UNAVAILABLE');
    }

    const target = await this.port.readStoredActivationTarget(id);
    const runtimeState = await getExternalGlobalCodexRuntimeState({
      globalCodexHomePath: runtime.storagePath,
    });
    const transactionOwnsProcessSet = options?.transaction
      ? isCodexRuntimeStateOwnedByUserEditors(runtimeState)
      : false;
    if (runtimeState.inspectionFailed || (runtimeState.isBusy && !transactionOwnsProcessSet)) {
      if (options?.transaction) {
        throw new Error('CODEX_EXTERNAL_PROCESS_BLOCKED');
      }
      const expectedActiveAccountId = await this.port.readCurrentActiveAccountId();
      await writePendingCodexActivation({
        runtimeId: runtime.id,
        recordId: id,
        requestedAt: Date.now(),
        expectedActiveAccountId,
        blockedProcesses: runtimeState.blockers,
        appliedAt: null,
      });
      return {
        account: target.account,
        appliedRuntimeId: runtime.id,
        didRestartIde: false,
        deferredUntilIdeRestart: true,
      };
    }

    return this.port.applyValidatedAccount({
      runtime,
      account: target.account,
      authFile: target.authFile,
      preservePendingActivation: Boolean(options?.transaction),
      expectedActiveAccountId: options?.transaction?.expectedActiveAccountId,
      deferPostCommitVerification: Boolean(options?.transaction),
    });
  }
}
