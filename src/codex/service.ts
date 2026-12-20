import type {
  CodexAccountActivationResult,
  CodexActivationRequest,
  CodexActivationStatus,
  CodexAccountSwitchResultCode,
  CodexAccountRecord,
  CodexLoginCompleteResult,
  CodexLoginStartResult,
  CodexPendingRuntimeApply,
  CodexCurrentStatus,
  CodexInstallationStatus,
} from './types';
import { CodexAccountStore } from './codexAccountStore';
import { CodexAdapter } from './codexAdapter';
import {
  CodexAccountSwitchCoordinator,
  type CodexSwitchRecoveryResult,
} from './codexAccountSwitchCoordinator';
import { CodexLoginSessionService } from './codexLoginSessionService';
import {
  activatePackagedFixtureAccount,
  waitForPackagedFixtureActivation,
  deletePackagedFixtureAccount,
  setPackagedFixturePriority,
  getPackagedFixtureStatus,
  isPackagedUiFixtureEnvironment,
  listPackagedFixtureAccounts,
  refreshPackagedFixtureAccount,
} from './packagedE2eFixture';
import { checkCredentialStorage } from '@/utils/security';
import { CodexActivationRequests } from './codexActivationRequests';

const usePackagedFixture =
  typeof __QUOTAWING_E2E_BUILD__ !== 'undefined' &&
  __QUOTAWING_E2E_BUILD__ &&
  isPackagedUiFixtureEnvironment();
const codexAdapter = new CodexAdapter();
const codexAccountSwitchCoordinator = CodexAccountSwitchCoordinator.createDefault(codexAdapter);
const activationRequests = new CodexActivationRequests();

function activationResult(
  account: CodexAccountRecord,
  transactionId: string,
  reasonCode: CodexAccountSwitchResultCode,
): CodexAccountActivationResult {
  const completed = reasonCode === 'completed' || reasonCode === 'already_applied';
  return {
    account,
    appliedRuntimeId: completed ? 'global-local' : null,
    didRestartIde: false,
    deferredUntilIdeRestart: false,
    transactionId,
    operationStatus: completed
      ? 'completed'
      : reasonCode === 'rollback_failed' || reasonCode === 'state_uncertain'
        ? 'recovery_required'
        : reasonCode === 'rolled_back' || reasonCode === 'verification_failed'
          ? 'failed'
          : 'blocked',
    reasonCode,
  };
}

function sanitizePendingActivation(
  pending: CodexPendingRuntimeApply | null,
): CodexPendingRuntimeApply | null {
  if (!pending) return null;
  return {
    runtimeId: pending.runtimeId,
    recordId: pending.recordId,
    requestedAt: pending.requestedAt,
    expectedActiveAccountId: pending.expectedActiveAccountId ?? null,
    appliedAt: pending.appliedAt ?? null,
    transactionId: pending.transactionId ?? null,
    coordinationPhase: pending.coordinationPhase ?? null,
    source: pending.source ?? null,
  };
}

export class CodexService {
  static async getInstallationStatus(): Promise<CodexInstallationStatus> {
    return codexAdapter.getInstallationStatus();
  }

  static async getCurrentStatus(options?: { refresh?: boolean }): Promise<CodexCurrentStatus> {
    const status = usePackagedFixture
      ? getPackagedFixtureStatus()
      : await codexAdapter.getCurrentStatus(options);
    return {
      ...status,
      pendingRuntimeApply: sanitizePendingActivation(status.pendingRuntimeApply),
      accountBridge: codexAccountSwitchCoordinator.getSnapshot(),
    };
  }

  static async refreshCurrentStatus(): Promise<CodexCurrentStatus> {
    return this.getCurrentStatus({ refresh: true });
  }

  static async initializeAccountSwitchState(): Promise<void> {
    await codexAccountSwitchCoordinator.initialize();
  }

  static async listCodexAccounts(): Promise<CodexAccountRecord[]> {
    if (usePackagedFixture) return listPackagedFixtureAccounts();
    return codexAdapter.listAccounts();
  }

  static async startCodexLogin(options?: {
    accountId?: string | null;
  }): Promise<CodexLoginStartResult> {
    if (!usePackagedFixture) await checkCredentialStorage();
    return CodexLoginSessionService.start(options);
  }

  static async startCodexDeviceCodeLogin(options?: {
    accountId?: string | null;
  }): Promise<CodexLoginStartResult> {
    if (!usePackagedFixture) await checkCredentialStorage();
    return CodexLoginSessionService.startDeviceCode(options);
  }

  static async completeCodexLogin(sessionId: string): Promise<CodexLoginCompleteResult> {
    if (!usePackagedFixture) await checkCredentialStorage();
    return CodexLoginSessionService.complete(sessionId);
  }

  static async cancelCodexLogin(sessionId: string): Promise<void> {
    return CodexLoginSessionService.cancel(sessionId);
  }

  static async refreshCodexAccount(id: string): Promise<CodexAccountRecord> {
    if (!usePackagedFixture) await checkCredentialStorage();
    return usePackagedFixture
      ? refreshPackagedFixtureAccount(id)
      : await codexAdapter.refreshAccount(id);
  }

  static async refreshAllCodexAccounts(options?: {
    background?: boolean;
    forceTokenRefresh?: boolean;
    refreshStaleTokens?: boolean;
    allowActiveBusyTempProbe?: boolean;
  }): Promise<CodexAccountRecord[]> {
    if (usePackagedFixture) {
      return listPackagedFixtureAccounts().map((account) =>
        refreshPackagedFixtureAccount(account.id),
      );
    }
    await checkCredentialStorage();
    return codexAdapter.refreshAllAccounts(options);
  }

  static async refreshActiveCodexAccount(options?: {
    refreshStaleTokens?: boolean;
  }): Promise<CodexAccountRecord | null> {
    await checkCredentialStorage();
    return codexAdapter.refreshActiveAccount(options);
  }

  static async resolveCodexAccountSwitchRecovery(): Promise<CodexSwitchRecoveryResult> {
    await checkCredentialStorage();
    return codexAccountSwitchCoordinator.resolveRecovery();
  }

  static async switchManagedAccount(from: string, to: string, transaction: string) {
    await checkCredentialStorage();
    return codexAccountSwitchCoordinator.switchFromManager(to, transaction, from);
  }

  static activateCodexAccount(
    id: string,
    transactionId: string,
  ): Promise<CodexAccountActivationResult> {
    return activationRequests.run({ accountId: id, transactionId }, () =>
      this.executeActivation(id, transactionId),
    );
  }

  static async getCodexActivationStatus(
    request: CodexActivationRequest,
  ): Promise<CodexActivationStatus> {
    const current = activationRequests.observe(request);
    if (current.state !== 'unknown' || usePackagedFixture) return current;
    const observed = await codexAccountSwitchCoordinator.observeTransaction(
      request.accountId,
      request.transactionId,
    );
    const latest = activationRequests.observe(request);
    if (latest.state !== 'unknown') return latest;
    if (observed.state !== 'settled') return { ...request, state: observed.state };
    const account = (await codexAdapter.listAccounts()).find(
      (item) => item.id === request.accountId,
    );
    if (!account) return { ...request, state: 'failed', errorCode: 'CODEX_ACCOUNT_NOT_FOUND' };
    return {
      ...request,
      state: 'completed',
      result: activationResult(account, request.transactionId, observed.result.code),
    };
  }

  private static async executeActivation(
    id: string,
    transactionId: string,
  ): Promise<CodexAccountActivationResult> {
    if (usePackagedFixture) {
      await waitForPackagedFixtureActivation();
      return {
        ...activatePackagedFixtureAccount(id),
        transactionId,
        operationStatus: 'completed',
        reasonCode: 'completed',
      };
    }
    await checkCredentialStorage();
    const target = (await codexAdapter.listAccounts()).find((account) => account.id === id);
    if (!target) throw new Error('CODEX_ACCOUNT_NOT_FOUND');
    const result = await codexAccountSwitchCoordinator.switchFromManager(id, transactionId);
    const account = (await codexAdapter.listAccounts()).find((item) => item.id === id) ?? target;
    return activationResult(account, transactionId, result.code);
  }

  static async setCodexAccountPriority(id: string, priority: number): Promise<void> {
    if (usePackagedFixture) return setPackagedFixturePriority(id, priority);
    await CodexAccountStore.updateMetadata(id, { priority });
  }

  static async deleteCodexAccount(id: string): Promise<void> {
    if (usePackagedFixture) {
      deletePackagedFixtureAccount(id);
      return;
    }
    await codexAdapter.deleteAccount(id);
  }
}
