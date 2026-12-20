import fs from 'fs';
import { createHash } from 'crypto';
import { CodexAccountStore, type CodexAuthJournalContext } from './codexAccountStore';
import { logger } from '../utils/logger';
import {
  createNonDestructiveStoredSnapshot,
  ensureCurrentDefaultSessionStored,
  listAccounts,
  refreshActiveAccount,
  refreshAccount,
  refreshAllAccounts,
  syncCurrentSessionIntoPool,
  toCodexAccountStoreError,
} from './codexAdapter/accountPool';
import {
  buildUnavailableSession,
  createCurrentStatusFromRuntimes,
  createRuntimeStatusSnapshot,
  createUnavailableRuntimeStatus,
  getMergedInstallationStatus,
  getRuntimeMismatch,
  probeRuntimeStatusFromAuthFile,
  readCachedStatus,
  writeCachedStatus,
} from './codexAdapter/status';
import {
  createRuntimeSelection,
  getActiveRuntimeOrThrow,
  getRuntimeById,
} from './codexAdapter/runtimeEnvironment';
import { runWithCodexAuthOperationLock } from './codexAuthOperationLock';
import { getCodexPlanTypeHint, readCodexAuthFile } from './codexAuth';
import {
  getPreferredCodexEmail,
  getPreferredPersistedWorkspace,
  getResolvedCodexWorkspace,
} from './codexAdapter/accountIdentity';
import { isTerminalCodexAuthError } from './codexAuthErrors';
import { getCodexIdentityKey, isCodexTeamPlan } from './codexIdentity';
import { decideCodexGlobalAuthFreshness } from './codexAuthFreshness';
import { recordCodexAuthOperation, type CodexAuthOperationType } from './codexAuthOperationJournal';
import {
  rollbackCodexGlobalAuthCommit,
  type CodexGlobalAuthCommitResult,
} from './codexGlobalAuthCommit';
import {
  readPendingCodexActivation,
  writePendingCodexActivation,
} from './codexAdapter/pendingActivation';
import { clearCodexLoginBrowserPartition } from './codexLoginBrowserWindowService';
import { removeCodexLoginPartition } from './codexLoginPartitionStore';
import {
  isCodexRuntimeStateOwnedByUserEditors,
  getCodexProcessFingerprintKey,
  getExternalGlobalCodexRuntimeState,
} from './codexAdapter/processState';
import { syncActiveCodexAccountQuotaOnly } from './codexAdapter/activeQuotaSync';
import { CodexActivationCoordinator } from './codexAdapter/activationCoordinator';
import {
  commitCodexActivationAuth,
  readCodexAuthFileMtimeMs,
} from './codexAdapter/activationCommit';
import type {
  CodexAccountApplyResult,
  CodexAccountRecord,
  CodexAuthFile,
  CodexPendingRuntimeApply,
  CodexAdapterContract,
  CodexCurrentStatus,
  CodexInstallationStatus,
  CodexRuntimeStatus,
} from './types';
import type { CodexRuntimeEnvironment } from './codexAdapter/types';

const PENDING_ACTIVATION_POLL_AUTH_READY_MIN_AGE_MS = 500;

function buildTerminalAuthQuarantinePath(authFilePath: string): string {
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  return `${authFilePath}.quotawing-invalid-${timestamp}`;
}

function getActiveGlobalAuthRefreshContext(runtime: CodexRuntimeEnvironment):
  | {
      codexHomePath: string;
      authFilePath: string;
    }
  | undefined {
  return runtime.authFilePath && runtime.storagePath
    ? {
        codexHomePath: runtime.storagePath,
        authFilePath: runtime.authFilePath,
      }
    : undefined;
}

function hasPreviousBlockingProcessStillAlive(input: {
  pending: CodexPendingRuntimeApply;
  blockers: NonNullable<CodexPendingRuntimeApply['blockedProcesses']>;
}): boolean {
  const previousKeys = new Set(
    (input.pending.blockedProcesses ?? []).map((processInfo) =>
      getCodexProcessFingerprintKey(processInfo),
    ),
  );
  if (previousKeys.size === 0) {
    return input.blockers.length > 0;
  }

  return input.blockers.some((processInfo) =>
    previousKeys.has(getCodexProcessFingerprintKey(processInfo)),
  );
}

function hasReloadedAfterPendingAuthWrite(input: {
  pending: CodexPendingRuntimeApply;
  blockers: NonNullable<CodexPendingRuntimeApply['blockedProcesses']>;
}): boolean {
  if (!input.pending.appliedAt) {
    return false;
  }

  const readyAfter = input.pending.appliedAt + PENDING_ACTIVATION_POLL_AUTH_READY_MIN_AGE_MS;
  return input.blockers.some(
    (processInfo) =>
      typeof processInfo.startedAt === 'number' && processInfo.startedAt >= readyAfter,
  );
}

export class CodexAdapter implements CodexAdapterContract {
  private readonly activationCoordinator = new CodexActivationCoordinator({
    resolveRuntimeSelection: () => this.resolveRuntimeSelection(),
    readStoredActivationTarget: (id) => this.readStoredActivationTarget(id),
    readCurrentActiveAccountId: () => this.readCurrentActiveAccountIdForActivation(),
    applyValidatedAccount: (input) => this.applyValidatedAccountToGlobalRuntime(input),
    verifyActivatedAccount: (input) => this.verifyActivatedGlobalAuthReady(input),
    shouldFinalizeAppliedPending: (input) => this.shouldFinalizeAppliedPendingActivation(input),
    finalizePending: (input) => this.finalizePendingActivation(input),
    hasPreviousBlockingProcessStillAlive,
    stagePendingForReload: (input) => this.stagePendingActivationAuthForReload(input),
  });

  private resolveRuntimeSelection() {
    return createRuntimeSelection();
  }

  private async probeRuntimeStatusFromAuthFile(
    runtime: CodexRuntimeEnvironment,
    authFile: CodexAuthFile | null,
    options?: {
      codexHomePath?: string;
      writeAuthFile?: boolean;
      refreshToken?: boolean;
    },
  ) {
    return probeRuntimeStatusFromAuthFile({
      runtime,
      authFile,
      getPreferredCodexEmail,
      ...options,
    });
  }

  private createRuntimeStatusFromStoredSnapshot(input: {
    runtime: CodexRuntimeEnvironment;
    authFile: CodexAuthFile | null;
    account?: CodexAccountRecord | null;
  }): CodexRuntimeStatus {
    const { runtime, authFile, account } = input;
    const snapshot = account?.snapshot ?? null;
    const lastUpdatedAt = Date.now();
    const session =
      snapshot?.session ??
      (authFile?.tokens?.account_id || authFile?.OPENAI_API_KEY
        ? {
            state: 'ready' as const,
            accountType: authFile.tokens ? ('chatgpt' as const) : ('apiKey' as const),
            authMode: authFile.tokens ? ('chatgpt' as const) : ('apikey' as const),
            email: getPreferredCodexEmail(authFile, account?.email ?? null),
            planType: null,
            requiresOpenaiAuth: false,
            serviceTier: null,
            agentMode: null,
            lastUpdatedAt,
          }
        : buildUnavailableSession('requires_login'));

    return createRuntimeStatusSnapshot(runtime, {
      installation: runtime.installation,
      session,
      // A quota refresh and a stored snapshot cannot attest the live session.
      liveAccountIdentityKey: null,
      quota: snapshot?.quota ?? null,
      quotaByLimitId: snapshot?.quotaByLimitId ?? null,
      authFilePath: runtime.authFilePath,
      stateDbPath: runtime.stateDbPath,
      storagePath: runtime.storagePath,
      authLastUpdatedAt: runtime.authLastUpdatedAt,
      extensionStateUpdatedAt: runtime.extensionStateUpdatedAt,
      lastUpdatedAt: snapshot?.lastUpdatedAt ?? lastUpdatedAt,
    });
  }

  async getInstallationStatus(): Promise<CodexInstallationStatus> {
    const selection = this.resolveRuntimeSelection();
    return getMergedInstallationStatus(
      selection.runtimes.map((runtime) =>
        createUnavailableRuntimeStatus(runtime, runtime.installation.reason),
      ),
      selection.activeRuntimeId,
    );
  }

  async getCurrentStatus(options?: { refresh?: boolean }): Promise<CodexCurrentStatus> {
    return runWithCodexAuthOperationLock(() => this.readCurrentStatus(options));
  }

  private async readCurrentStatus(options?: { refresh?: boolean }): Promise<CodexCurrentStatus> {
    const selection = this.resolveRuntimeSelection();
    const activeRuntime = getRuntimeById(selection, selection.activeRuntimeId);
    if (options?.refresh === true) {
      await this.flushPendingActivationIfSafe(activeRuntime);
    }

    const pendingRuntimeApply = await readPendingCodexActivation();
    const cached = readCachedStatus();

    const shouldProbeLive =
      options?.refresh === true ||
      !cached ||
      cached.session.state !== 'ready' ||
      cached.activeRuntimeId !== selection.activeRuntimeId ||
      cached.runtimes.length !== selection.runtimes.length;

    if (!shouldProbeLive && cached) {
      return {
        ...cached,
        isProcessRunning: cached.session.state === 'ready',
        pendingRuntimeApply,
        fromCache: true,
      };
    }

    const globalRuntimeState =
      shouldProbeLive && activeRuntime
        ? await getExternalGlobalCodexRuntimeState({
            globalCodexHomePath: activeRuntime.storagePath,
          })
        : { isBusy: false, blockers: [], inspectionFailed: false };

    if ((globalRuntimeState.inspectionFailed || globalRuntimeState.isBusy) && activeRuntime) {
      const authFile = activeRuntime.authFilePath
        ? readCodexAuthFile(activeRuntime.authFilePath)
        : null;
      let activeAccount = await CodexAccountStore.getActiveAccount().catch((error) => {
        logger.warn('Failed to read active Codex account while global runtime is busy', error);
        return null;
      });
      const quotaSync = await syncActiveCodexAccountQuotaOnly({
        runtime: activeRuntime,
        account: activeAccount,
        authFile,
      });
      activeAccount = quotaSync.account ?? activeAccount;
      const runtimeStatus = this.createRuntimeStatusFromStoredSnapshot({
        runtime: activeRuntime,
        authFile,
        account: activeAccount,
      });
      const status = createCurrentStatusFromRuntimes({
        runtimes: [runtimeStatus],
        activeRuntimeId: selection.activeRuntimeId,
        requiresRuntimeSelection: selection.requiresRuntimeSelection,
        hasRuntimeMismatch: getRuntimeMismatch(),
        pendingRuntimeApply,
        isProcessRunning: true,
        fromCache: !quotaSync.didUpdate,
      });
      if (quotaSync.didUpdate) {
        writeCachedStatus(status);
      }
      return status;
    }

    const runtimeResults = await Promise.all(
      selection.runtimes.map(async (runtime) => {
        const authFile = runtime.authFilePath ? readCodexAuthFile(runtime.authFilePath) : null;
        const useLiveCodexHome =
          runtime.id === selection.activeRuntimeId && Boolean(runtime.storagePath);
        const probe = await this.probeRuntimeStatusFromAuthFile(runtime, authFile, {
          codexHomePath: useLiveCodexHome ? (runtime.storagePath ?? undefined) : undefined,
          writeAuthFile: !useLiveCodexHome,
          refreshToken: false,
        });
        const current =
          useLiveCodexHome && runtime.authFilePath
            ? readCodexAuthFile(runtime.authFilePath)
            : authFile;
        if (
          !this.areCodexAuthFilesEquivalent(current, authFile) &&
          (!probe.refreshedAuthFile ||
            !this.areCodexAuthFilesEquivalent(current, probe.refreshedAuthFile))
        ) {
          return {
            runtime,
            authFile: null,
            status: {
              ...probe.status,
              session: buildUnavailableSession('unavailable'),
              liveAccountIdentityKey: null,
              quota: null,
              quotaByLimitId: null,
            },
            authError: 'CODEX_AUTH_IDENTITY_MISMATCH',
          };
        }
        return {
          runtime,
          authFile: current,
          status: probe.status,
          authError: probe.authError,
        };
      }),
    );

    const status = createCurrentStatusFromRuntimes({
      runtimes: runtimeResults.map((result) => result.status),
      activeRuntimeId: selection.activeRuntimeId,
      requiresRuntimeSelection: selection.requiresRuntimeSelection,
      hasRuntimeMismatch: getRuntimeMismatch(),
      pendingRuntimeApply,
      isProcessRunning: runtimeResults.some((result) => result.status.session.state === 'ready'),
      fromCache: false,
    });

    if (
      pendingRuntimeApply ||
      runtimeResults.some((result) => result.authError === 'CODEX_AUTH_IDENTITY_MISMATCH')
    )
      return status;
    if (status.session.state === 'ready') {
      writeCachedStatus(status);
      const activeRuntimeResult = runtimeResults.find(
        (result) => result.runtime.id === status.activeRuntimeId,
      );
      if (status.liveAccountIdentityKey && activeRuntimeResult?.authFile?.tokens?.account_id) {
        await syncCurrentSessionIntoPool(status, activeRuntimeResult.authFile);
      }
      return status;
    }

    const liveAuthRuntimeResult = runtimeResults.find(
      (result) =>
        result.runtime.id === status.activeRuntimeId && result.authFile?.tokens?.account_id,
    );
    if (liveAuthRuntimeResult?.authFile?.tokens?.account_id) {
      try {
        const terminalAuthError = liveAuthRuntimeResult.authError
          ? isTerminalCodexAuthError(new Error(liveAuthRuntimeResult.authError))
          : false;
        await ensureCurrentDefaultSessionStored(liveAuthRuntimeResult.authFile, {
          preferredStatus: terminalAuthError ? status : undefined,
          makeActive: true,
        });
        if (terminalAuthError && liveAuthRuntimeResult.runtime.authFilePath) {
          this.quarantineTerminalGlobalAuthFile({
            authFilePath: liveAuthRuntimeResult.runtime.authFilePath,
            expectedAuthFile: liveAuthRuntimeResult.authFile,
            reason: 'terminal_auth_probe_failure',
          });
        }
      } catch (error) {
        logger.warn(
          'Failed to align the active Codex pool account with the current auth file while live status was unavailable',
          error,
        );
      }
    }

    if (cached) {
      return {
        ...cached,
        installation: status.installation,
        activeRuntimeId: status.activeRuntimeId,
        requiresRuntimeSelection: status.requiresRuntimeSelection,
        hasRuntimeMismatch: status.hasRuntimeMismatch,
        pendingRuntimeApply,
        runtimes: status.runtimes,
        fromCache: true,
      };
    }

    return status;
  }

  async listAccounts(): Promise<CodexAccountRecord[]> {
    return listAccounts();
  }

  async refreshAccount(
    id: string,
    options?: { suppressExpectedSecurityLogs?: boolean },
  ): Promise<CodexAccountRecord> {
    return runWithCodexAuthOperationLock(async () => {
      if (await readPendingCodexActivation())
        throw new Error('CODEX_PENDING_ACTIVATION_UNRESOLVED');
      const runtime = getActiveRuntimeOrThrow(this.resolveRuntimeSelection());
      const account = await CodexAccountStore.getAccount(id);
      if (account?.isActive) {
        const activeGlobalAuth = getActiveGlobalAuthRefreshContext(runtime);
        if (!activeGlobalAuth) {
          logger.info(
            'Skipping active Codex account refresh because global auth path is unavailable.',
          );
          return account;
        }

        const runtimeState = await getExternalGlobalCodexRuntimeState({
          globalCodexHomePath: runtime.storagePath,
        });
        if (runtimeState.isBusy) {
          logger.info(
            'Skipping temp Codex app-server refresh for the active account while VS Code/Codex is running.',
          );
          return account;
        }

        return refreshAccount({
          id,
          runtime,
          options,
          forceTokenRefresh: true,
          activeGlobalAuth,
          allowActiveGlobalTokenRefresh: true,
          allowGlobalAuthRepair: true,
        });
      }

      return refreshAccount({ id, runtime, options, forceTokenRefresh: true });
    });
  }

  async refreshAllAccounts(options?: {
    background?: boolean;
    forceTokenRefresh?: boolean;
    refreshStaleTokens?: boolean;
    allowActiveBusyTempProbe?: boolean;
  }): Promise<CodexAccountRecord[]> {
    return runWithCodexAuthOperationLock(async () => {
      if (await readPendingCodexActivation())
        throw new Error('CODEX_PENDING_ACTIVATION_UNRESOLVED');
      const runtime = getActiveRuntimeOrThrow(this.resolveRuntimeSelection());
      const runtimeState = await getExternalGlobalCodexRuntimeState({
        globalCodexHomePath: runtime.storagePath,
      });
      const isUserInitiated = options?.background !== true;
      const refreshStaleTokens = options?.refreshStaleTokens ?? options?.background === true;
      const allowActiveBusyTempProbe =
        options?.background === true && options.allowActiveBusyTempProbe === true;
      return refreshAllAccounts(runtime, {
        background: options?.background,
        forceTokenRefresh: options?.forceTokenRefresh ?? isUserInitiated,
        refreshStaleTokens,
        includeActive: !runtimeState.isBusy || allowActiveBusyTempProbe,
        activeGlobalAuth: !runtimeState.isBusy
          ? getActiveGlobalAuthRefreshContext(runtime)
          : undefined,
        allowActiveGlobalTokenRefresh:
          (isUserInitiated && options?.forceTokenRefresh !== false) || refreshStaleTokens,
        allowGlobalAuthRepair: isUserInitiated && options?.forceTokenRefresh !== false,
      });
    });
  }

  async refreshActiveAccount(options?: {
    refreshStaleTokens?: boolean;
  }): Promise<CodexAccountRecord | null> {
    return runWithCodexAuthOperationLock(async () => {
      if (await readPendingCodexActivation())
        throw new Error('CODEX_PENDING_ACTIVATION_UNRESOLVED');
      const runtime = getActiveRuntimeOrThrow(this.resolveRuntimeSelection());
      const runtimeState = await getExternalGlobalCodexRuntimeState({
        globalCodexHomePath: runtime.storagePath,
      });
      if (runtimeState.isBusy) {
        logger.info('Refreshing active Codex quota only while VS Code/Codex is running.');
        const authFile = runtime.authFilePath ? readCodexAuthFile(runtime.authFilePath) : null;
        const quotaSync = await syncActiveCodexAccountQuotaOnly({
          runtime,
          authFile,
        });
        return quotaSync.account;
      }

      return refreshActiveAccount(runtime, {
        activeGlobalAuth: getActiveGlobalAuthRefreshContext(runtime),
        refreshIfStale: options?.refreshStaleTokens,
      });
    });
  }

  private async validateStoredAccountForActivation(input: {
    runtime: CodexRuntimeEnvironment;
    account: CodexAccountRecord;
    authFile: CodexAuthFile;
  }): Promise<{
    account: CodexAccountRecord;
    authFile: CodexAuthFile;
  }> {
    const { runtime, account, authFile } = input;
    if (authFile.tokens?.account_id && authFile.tokens.account_id !== account.accountId) {
      throw new Error('CODEX_AUTH_IDENTITY_MISMATCH');
    }

    const probe = await this.probeRuntimeStatusFromAuthFile(runtime, authFile, {
      refreshToken: false,
    });
    if (probe.status.session.state !== 'ready') {
      throw new Error('CODEX_STORED_AUTH_REQUIRES_LOGIN');
    }

    if (probe.status.liveAccountIdentityKey !== this.getAccountIdentityKey(account)) {
      throw new Error('CODEX_AUTH_IDENTITY_MISMATCH');
    }

    const status = createCurrentStatusFromRuntimes({
      runtimes: [probe.status],
      activeRuntimeId: runtime.id,
      requiresRuntimeSelection: false,
      hasRuntimeMismatch: false,
      pendingRuntimeApply: null,
      isProcessRunning: true,
      fromCache: false,
    });
    const persisted = await CodexAccountStore.upsertAccount({
      existingId: account.id,
      email: getPreferredCodexEmail(authFile, status.session.email ?? account.email),
      label: account.label,
      accountId: authFile.tokens?.account_id ?? account.accountId,
      authMode: status.session.authMode ?? authFile.auth_mode,
      workspace: account.workspace,
      authFile,
      snapshot: createNonDestructiveStoredSnapshot(account, status),
      makeActive: false,
      authOperationType: 'activate',
      authOperationReason: 'validate_stored_account_for_activation',
    });

    return {
      account: persisted,
      authFile,
    };
  }

  private async readStoredActivationTarget(id: string): Promise<{
    account: CodexAccountRecord;
    authFile: CodexAuthFile;
  }> {
    const account = await CodexAccountStore.getAccount(id);
    if (!account) {
      throw new Error('CODEX_ACCOUNT_NOT_FOUND');
    }

    if (account.snapshot?.session.state === 'requires_login') {
      throw new Error('CODEX_STORED_AUTH_REQUIRES_LOGIN');
    }

    const authFile = await CodexAccountStore.readAuthFile(id);
    if (!authFile?.tokens?.account_id && !authFile?.OPENAI_API_KEY) {
      throw new Error('CODEX_AUTH_FILE_NOT_FOUND');
    }

    if (authFile.tokens?.account_id && authFile.tokens.account_id !== account.accountId) {
      throw new Error('CODEX_AUTH_IDENTITY_MISMATCH');
    }

    return { account, authFile };
  }

  private quarantineTerminalGlobalAuthFile(input: {
    authFilePath: string;
    expectedAuthFile: CodexAuthFile;
    reason: string;
  }): void {
    const currentAuthFile = readCodexAuthFile(input.authFilePath);
    if (
      this.getCodexAuthFingerprint(currentAuthFile) !==
      this.getCodexAuthFingerprint(input.expectedAuthFile)
    ) {
      return;
    }

    const quarantinePath = buildTerminalAuthQuarantinePath(input.authFilePath);
    const startedAt = Date.now();
    try {
      fs.renameSync(input.authFilePath, quarantinePath);
      recordCodexAuthOperation({
        operationType: 'logout',
        outcome: 'success',
        beforeAuthFile: currentAuthFile,
        afterAuthFile: null,
        authMtimeMs: readCodexAuthFileMtimeMs(quarantinePath),
        startedAt,
        reason: input.reason,
      });
      logger.warn(
        `Quarantined terminal Codex global auth file after ${input.reason}: ${quarantinePath}`,
      );
    } catch (error) {
      recordCodexAuthOperation({
        operationType: 'logout',
        outcome: 'failure',
        beforeAuthFile: currentAuthFile,
        afterAuthFile: currentAuthFile,
        authMtimeMs: readCodexAuthFileMtimeMs(input.authFilePath),
        startedAt,
        reason: input.reason,
        errorMessage: error instanceof Error ? error.message : String(error),
      });
      logger.warn('Failed to quarantine terminal Codex global auth file', error);
    }
  }

  private readGlobalAuthSnapshot(authFilePath: string): {
    authFile: CodexAuthFile | null;
    mtimeMs: number | null;
  } {
    return {
      authFile: readCodexAuthFile(authFilePath),
      mtimeMs: readCodexAuthFileMtimeMs(authFilePath),
    };
  }

  private isAuthFileForActivationAccount(
    account: CodexAccountRecord,
    authFile: CodexAuthFile | null,
  ): boolean {
    if (!authFile?.tokens) {
      return false;
    }

    const accountId = authFile?.tokens?.account_id?.trim();
    if (!accountId || accountId !== account.accountId) {
      return false;
    }

    if (!account.workspace) {
      return true;
    }

    const planType = account.snapshot?.session.planType ?? getCodexPlanTypeHint(authFile);
    const derivedWorkspace = getResolvedCodexWorkspace(authFile, planType, account.email);
    if (isCodexTeamPlan(planType)) return derivedWorkspace?.id === account.workspace.id;
    const workspace = getPreferredPersistedWorkspace({
      derivedWorkspace,
      existingWorkspace: account.workspace,
    });
    if (!workspace) {
      return true;
    }

    return (
      getCodexIdentityKey({ accountId, workspace }) ===
      getCodexIdentityKey({
        accountId: account.accountId,
        workspace: account.workspace,
      })
    );
  }

  private async preserveCurrentGlobalAuth(input: {
    currentAuthFile: CodexAuthFile | null;
  }): Promise<void> {
    const { currentAuthFile } = input;
    if (!currentAuthFile?.tokens?.account_id) {
      return;
    }

    await ensureCurrentDefaultSessionStored(currentAuthFile, {
      makeActive: true,
      requirePersistence: true,
    });
  }

  private async persistReadyGlobalAuthForActivation(input: {
    runtime: CodexRuntimeEnvironment;
    account: CodexAccountRecord;
    authFile: CodexAuthFile;
  }): Promise<CodexAccountRecord> {
    const { runtime, account, authFile } = input;
    const probe = await this.probeRuntimeStatusFromAuthFile(runtime, authFile, {
      codexHomePath: runtime.storagePath ?? undefined,
      writeAuthFile: false,
      refreshToken: false,
    });
    if (probe.status.session.state !== 'ready') {
      throw new Error('CODEX_GLOBAL_AUTH_REQUIRES_LOGIN');
    }
    if (probe.status.liveAccountIdentityKey !== this.getAccountIdentityKey(account)) {
      throw new Error('CODEX_AUTH_IDENTITY_MISMATCH');
    }

    const status = createCurrentStatusFromRuntimes({
      runtimes: [probe.status],
      activeRuntimeId: runtime.id,
      requiresRuntimeSelection: false,
      hasRuntimeMismatch: false,
      pendingRuntimeApply: null,
      isProcessRunning: true,
      fromCache: false,
    });
    const workspace = getPreferredPersistedWorkspace({
      derivedWorkspace: getResolvedCodexWorkspace(
        authFile,
        status.session.planType,
        status.session.email,
      ),
      existingWorkspace: account.workspace,
    });

    return CodexAccountStore.upsertAccount({
      existingId: account.id,
      email: getPreferredCodexEmail(authFile, status.session.email ?? account.email),
      label: account.label,
      accountId: authFile.tokens?.account_id ?? account.accountId,
      authMode: status.session.authMode ?? authFile.auth_mode,
      workspace,
      authFile,
      snapshot: createNonDestructiveStoredSnapshot(account, status),
      makeActive: false,
      authOperationType: 'activate',
      authOperationReason: 'keep_fresher_global_auth_for_activation',
    });
  }

  private async keepFresherGlobalAuthForActivation(input: {
    runtime: CodexRuntimeEnvironment;
    account: CodexAccountRecord;
    targetAuthFile: CodexAuthFile;
    targetLastRefreshedAt: number | null;
    globalAuthFile: CodexAuthFile | null;
    globalMtimeMs: number | null;
  }): Promise<CodexAccountRecord | null> {
    const { account, globalAuthFile } = input;
    if (!this.isAuthFileForActivationAccount(account, globalAuthFile)) {
      return null;
    }

    const decision = decideCodexGlobalAuthFreshness({
      globalAuthFile,
      targetAuthFile: input.targetAuthFile,
      globalMtimeMs: input.globalMtimeMs,
      targetLastRefreshedAt: input.targetLastRefreshedAt,
    });
    if (decision !== 'keep_global' || !globalAuthFile) {
      return null;
    }

    return this.persistReadyGlobalAuthForActivation({
      runtime: input.runtime,
      account,
      authFile: globalAuthFile,
    });
  }

  private async verifyActivatedGlobalAuthReady(input: {
    runtime: CodexRuntimeEnvironment;
    account: CodexAccountRecord;
  }): Promise<CodexCurrentStatus> {
    const { runtime, account } = input;
    if (!runtime.authFilePath) {
      throw new Error('CODEX_GLOBAL_CLI_UNAVAILABLE');
    }

    const authFile = readCodexAuthFile(runtime.authFilePath);
    if (!authFile || !this.isAuthFileForActivationAccount(account, authFile)) {
      throw new Error('CODEX_ACTIVATION_AUTH_IDENTITY_MISMATCH');
    }

    const probe = await this.probeRuntimeStatusFromAuthFile(runtime, authFile, {
      codexHomePath: runtime.storagePath ?? undefined,
      writeAuthFile: false,
      refreshToken: false,
    });
    const status = createCurrentStatusFromRuntimes({
      runtimes: [probe.status],
      activeRuntimeId: runtime.id,
      requiresRuntimeSelection: false,
      hasRuntimeMismatch: false,
      pendingRuntimeApply: null,
      isProcessRunning: true,
      fromCache: false,
    });

    const expectedIdentityKey = this.getAccountIdentityKey(account);
    const hasExpectedIdentity =
      status.liveAccountIdentityKey === expectedIdentityKey &&
      !status.fromCache &&
      this.isAuthFileForActivationAccount(account, readCodexAuthFile(runtime.authFilePath));
    if (!hasExpectedIdentity) throw new Error('CODEX_ACTIVATION_AUTH_IDENTITY_MISMATCH');
    if (status.session.state === 'ready') {
      return status;
    }

    await CodexAccountStore.upsertAccount({
      existingId: account.id,
      email: getPreferredCodexEmail(authFile, status.session.email ?? account.email),
      label: account.label,
      accountId: authFile.tokens?.account_id ?? account.accountId,
      authMode: status.session.authMode ?? authFile.auth_mode ?? account.authMode,
      workspace: account.workspace,
      authFile,
      snapshot: createNonDestructiveStoredSnapshot(account, status),
      makeActive: false,
      authOperationType: 'refresh',
      authOperationReason: 'activation_failed_post_commit_probe',
    });

    throw new Error('CODEX_ACTIVATION_AUTH_PROBE_FAILED');
  }

  private async restorePreviousActiveAfterActivationFailure(input: {
    previousActiveAccountId: string | null;
    activatedAccountId: string;
  }): Promise<void> {
    if (
      !input.previousActiveAccountId ||
      input.previousActiveAccountId === input.activatedAccountId
    ) {
      return;
    }

    try {
      await CodexAccountStore.setActiveIfCurrentMatches(
        input.previousActiveAccountId,
        input.activatedAccountId,
        {
          operationType: 'activate',
          reason: 'direct_activation_failed_probe_rollback',
        },
      );
    } catch (error) {
      logger.warn(
        'Failed to restore previous active Codex account after activation probe failure',
        error,
      );
    }
  }

  private getCodexAuthComparisonKey(authFile: CodexAuthFile | null): string | null {
    if (!authFile) {
      return null;
    }

    return JSON.stringify({
      authMode: authFile.auth_mode ?? null,
      apiKey: authFile.OPENAI_API_KEY ?? null,
      tokens: authFile.tokens
        ? {
            accountId: authFile.tokens.account_id,
            accessToken: authFile.tokens.access_token,
            refreshToken: authFile.tokens.refresh_token,
            idToken: authFile.tokens.id_token,
          }
        : null,
      lastRefresh: authFile.last_refresh ?? null,
    });
  }

  private getCodexAuthFingerprint(authFile: CodexAuthFile | null): string | null {
    const comparisonKey = this.getCodexAuthComparisonKey(authFile);
    return comparisonKey ? createHash('sha256').update(comparisonKey).digest('hex') : null;
  }

  private getAccountIdentityKey(account: CodexAccountRecord): string {
    return getCodexIdentityKey({
      accountId: account.accountId,
      workspace: account.workspace,
    });
  }

  private getPendingAppliedAuthMarker(input: {
    account: CodexAccountRecord;
    authFile: CodexAuthFile | null;
    mtimeMs: number | null;
  }): Pick<
    CodexPendingRuntimeApply,
    'appliedAuthFingerprint' | 'appliedAuthIdentityKey' | 'appliedAuthMtimeMs'
  > {
    return {
      appliedAuthFingerprint: this.getCodexAuthFingerprint(input.authFile),
      appliedAuthIdentityKey: this.getAccountIdentityKey(input.account),
      appliedAuthMtimeMs: input.mtimeMs,
    };
  }

  private readPendingAppliedAuthMarker(input: {
    runtime: CodexRuntimeEnvironment;
    account: CodexAccountRecord;
  }): Pick<
    CodexPendingRuntimeApply,
    'appliedAuthFingerprint' | 'appliedAuthIdentityKey' | 'appliedAuthMtimeMs'
  > {
    if (!input.runtime.authFilePath) {
      return {
        appliedAuthFingerprint: null,
        appliedAuthIdentityKey: this.getAccountIdentityKey(input.account),
        appliedAuthMtimeMs: null,
      };
    }

    const snapshot = this.readGlobalAuthSnapshot(input.runtime.authFilePath);
    return this.getPendingAppliedAuthMarker({
      account: input.account,
      authFile: snapshot.authFile,
      mtimeMs: snapshot.mtimeMs,
    });
  }

  private areCodexAuthFilesEquivalent(
    left: CodexAuthFile | null,
    right: CodexAuthFile | null,
  ): boolean {
    return this.getCodexAuthComparisonKey(left) === this.getCodexAuthComparisonKey(right);
  }

  private isPendingAppliedAuthMarkerCurrent(input: {
    pending: CodexPendingRuntimeApply;
    account: CodexAccountRecord;
    authFile: CodexAuthFile | null;
    mtimeMs: number | null;
  }): boolean {
    const { pending, account, authFile, mtimeMs } = input;
    if (!pending.appliedAuthFingerprint || !pending.appliedAuthIdentityKey) {
      return false;
    }

    if (pending.appliedAuthIdentityKey !== this.getAccountIdentityKey(account)) {
      return false;
    }

    if (!this.isAuthFileForActivationAccount(account, authFile)) {
      return false;
    }

    const currentFingerprint = this.getCodexAuthFingerprint(authFile);
    if (currentFingerprint !== pending.appliedAuthFingerprint) {
      return false;
    }

    return !(
      typeof pending.appliedAuthMtimeMs === 'number' &&
      typeof mtimeMs === 'number' &&
      mtimeMs !== pending.appliedAuthMtimeMs
    );
  }

  private async canFinalizePendingActivationFromMarker(input: {
    pending: CodexPendingRuntimeApply;
    runtime: CodexRuntimeEnvironment;
  }): Promise<boolean> {
    if (!input.runtime.authFilePath) {
      return false;
    }

    const target = await this.readStoredActivationTarget(input.pending.recordId);
    const globalAuth = this.readGlobalAuthSnapshot(input.runtime.authFilePath);
    return this.isPendingAppliedAuthMarkerCurrent({
      pending: input.pending,
      account: target.account,
      authFile: globalAuth.authFile,
      mtimeMs: globalAuth.mtimeMs,
    });
  }

  private async shouldFinalizeAppliedPendingActivation(input: {
    pending: CodexPendingRuntimeApply;
    runtime: CodexRuntimeEnvironment;
    blockers: NonNullable<CodexPendingRuntimeApply['blockedProcesses']>;
  }): Promise<boolean> {
    if (hasReloadedAfterPendingAuthWrite(input)) {
      if (!input.pending.appliedAuthFingerprint || !input.pending.appliedAuthIdentityKey) {
        return true;
      }

      return this.canFinalizePendingActivationFromMarker({
        pending: input.pending,
        runtime: input.runtime,
      });
    }

    if (hasPreviousBlockingProcessStillAlive(input)) {
      return false;
    }

    return this.canFinalizePendingActivationFromMarker({
      pending: input.pending,
      runtime: input.runtime,
    });
  }

  private async writeGlobalAuthFileAndCommit(input: {
    authFilePath: string;
    targetAuthFile: CodexAuthFile;
    expectedBeforeAuthFile: CodexAuthFile | null;
    commit: (journal: Partial<CodexAuthJournalContext>) => Promise<void>;
    rollbackReason: string;
    operationType?: CodexAuthOperationType;
    account?: CodexAccountRecord | null;
  }): Promise<CodexGlobalAuthCommitResult> {
    return commitCodexActivationAuth({
      ...input,
      areAuthFilesEquivalent: (left, right) => this.areCodexAuthFilesEquivalent(left, right),
      isAuthFileForAccount: (account, authFile) =>
        this.isAuthFileForActivationAccount(account, authFile),
    });
  }

  private async clearPendingCodexActivationBestEffort(reason: string): Promise<void> {
    try {
      await writePendingCodexActivation(null);
    } catch (error) {
      logger.warn(`Failed to clear pending Codex activation after ${reason}`, error);
    }
  }

  private async readCurrentActiveAccountIdForActivation(): Promise<string | null> {
    const activeAccount = await CodexAccountStore.getActiveAccount();
    return activeAccount?.id ?? null;
  }

  private async resolvePendingExpectedActiveAccountId(
    pending: CodexPendingRuntimeApply,
  ): Promise<string | null> {
    if ('expectedActiveAccountId' in pending) {
      return pending.expectedActiveAccountId ?? null;
    }

    return this.readCurrentActiveAccountIdForActivation();
  }

  private async applyValidatedAccountToGlobalRuntime(input: {
    runtime: CodexRuntimeEnvironment;
    account: CodexAccountRecord;
    authFile: CodexAuthFile;
    preservePendingActivation?: boolean;
    deferPostCommitVerification?: boolean;
    expectedActiveAccountId?: string | null;
  }): Promise<CodexAccountApplyResult> {
    const { runtime, account, authFile } = input;
    if (!runtime.authFilePath) {
      throw new Error('CODEX_GLOBAL_CLI_UNAVAILABLE');
    }

    const initialAuth = readCodexAuthFile(runtime.authFilePath);
    if (input.expectedActiveAccountId !== undefined) {
      const previous = await CodexAccountStore.getActiveAccount();
      if (
        (previous?.id ?? null) !== input.expectedActiveAccountId ||
        (initialAuth &&
          !this.isAuthFileForActivationAccount(account, initialAuth) &&
          (!previous || !this.isAuthFileForActivationAccount(previous, initialAuth)))
      ) {
        throw new Error('CODEX_ACTIVATION_AUTH_IDENTITY_MISMATCH');
      }
    }

    const validated = await this.validateStoredAccountForActivation({
      runtime,
      account,
      authFile,
    });

    const currentAuth = this.readGlobalAuthSnapshot(runtime.authFilePath);
    if (!this.areCodexAuthFilesEquivalent(initialAuth, currentAuth.authFile))
      throw new Error('CODEX_GLOBAL_AUTH_COMMIT_PRECONDITION_FAILED');
    const currentAuthFile = currentAuth.authFile;
    if (
      currentAuthFile?.tokens?.account_id &&
      !this.isAuthFileForActivationAccount(validated.account, currentAuthFile)
    ) {
      await this.preserveCurrentGlobalAuth({ currentAuthFile });
    }

    const preservedGlobalAccount = await this.keepFresherGlobalAuthForActivation({
      runtime,
      account: validated.account,
      targetAuthFile: validated.authFile,
      targetLastRefreshedAt: account.lastRefreshedAt,
      globalAuthFile: currentAuthFile,
      globalMtimeMs: currentAuth.mtimeMs,
    });
    const expectedActiveAccountId = await this.readCurrentActiveAccountIdForActivation();
    if (
      input.expectedActiveAccountId !== undefined &&
      expectedActiveAccountId !== input.expectedActiveAccountId
    )
      throw new Error('CODEX_GLOBAL_AUTH_COMMIT_PRECONDITION_FAILED');
    const state = await getExternalGlobalCodexRuntimeState({
      globalCodexHomePath: runtime.storagePath,
    });
    if (
      state.inspectionFailed ||
      (state.isBusy &&
        !(input.preservePendingActivation && isCodexRuntimeStateOwnedByUserEditors(state)))
    )
      throw new Error('CODEX_EXTERNAL_PROCESS_BLOCKED');
    if (!this.areCodexAuthFilesEquivalent(currentAuthFile, readCodexAuthFile(runtime.authFilePath)))
      throw new Error('CODEX_GLOBAL_AUTH_COMMIT_PRECONDITION_FAILED');
    let globalCommit: CodexGlobalAuthCommitResult | null = null;
    if (preservedGlobalAccount) {
      await CodexAccountStore.setActiveIfCurrentMatches(account.id, expectedActiveAccountId, {
        operationType: 'activate',
        reason: 'direct_activation_preserved_global_auth',
      });
    } else {
      globalCommit = await this.writeGlobalAuthFileAndCommit({
        authFilePath: runtime.authFilePath,
        targetAuthFile: validated.authFile,
        expectedBeforeAuthFile: currentAuthFile,
        rollbackReason: 'direct_activation',
        account: validated.account,
        commit: (journal) =>
          CodexAccountStore.setActiveIfCurrentMatches(account.id, expectedActiveAccountId, journal),
      });
    }
    if (input.deferPostCommitVerification) {
      return {
        account: preservedGlobalAccount ?? validated.account,
        appliedRuntimeId: runtime.id,
        didRestartIde: false,
        deferredUntilIdeRestart: false,
      };
    }
    let verifiedStatus: CodexCurrentStatus;
    try {
      verifiedStatus = await this.verifyActivatedGlobalAuthReady({
        runtime,
        account: validated.account,
      });
    } catch (error) {
      if (globalCommit) {
        const rollback = rollbackCodexGlobalAuthCommit(globalCommit);
        if (rollback.status === 'failed') {
          logger.warn('Failed to roll back Codex global auth after activation probe failure', {
            error: rollback.errorMessage,
          });
        }
      }
      await this.restorePreviousActiveAfterActivationFailure({
        previousActiveAccountId: expectedActiveAccountId,
        activatedAccountId: account.id,
      });
      throw error;
    }
    if (!input.preservePendingActivation) {
      await this.clearPendingCodexActivationBestEffort('direct activation');
    }
    const refreshed = await CodexAccountStore.getAccount(account.id);

    return {
      account: refreshed ?? preservedGlobalAccount ?? validated.account,
      appliedRuntimeId: verifiedStatus.activeRuntimeId,
      didRestartIde: false,
      deferredUntilIdeRestart: false,
    };
  }

  private async stagePendingActivationAuthForReload(input: {
    runtime: CodexRuntimeEnvironment;
    pending: CodexPendingRuntimeApply;
    blockers: NonNullable<CodexPendingRuntimeApply['blockedProcesses']>;
  }): Promise<void> {
    const { runtime, pending, blockers } = input;
    if (!runtime.authFilePath) {
      return;
    }

    const target = await this.readStoredActivationTarget(pending.recordId);
    const validated = await this.validateStoredAccountForActivation({
      runtime,
      account: target.account,
      authFile: target.authFile,
    });
    const currentAuth = this.readGlobalAuthSnapshot(runtime.authFilePath);
    const currentAuthFile = currentAuth.authFile;
    if (
      currentAuthFile?.tokens?.account_id &&
      !this.isAuthFileForActivationAccount(validated.account, currentAuthFile)
    ) {
      await this.preserveCurrentGlobalAuth({ currentAuthFile });
    }

    const preservedGlobalAccount = await this.keepFresherGlobalAuthForActivation({
      runtime,
      account: validated.account,
      targetAuthFile: validated.authFile,
      targetLastRefreshedAt: target.account.lastRefreshedAt,
      globalAuthFile: currentAuthFile,
      globalMtimeMs: currentAuth.mtimeMs,
    });
    if (preservedGlobalAccount) {
      await writePendingCodexActivation({
        ...pending,
        blockedProcesses: blockers,
        appliedAt: Date.now(),
        ...this.readPendingAppliedAuthMarker({
          runtime,
          account: validated.account,
        }),
      });
      return;
    }

    const state = await getExternalGlobalCodexRuntimeState({
      globalCodexHomePath: runtime.storagePath,
    });
    if (
      state.inspectionFailed ||
      !isCodexRuntimeStateOwnedByUserEditors(state) ||
      !this.areCodexAuthFilesEquivalent(currentAuthFile, readCodexAuthFile(runtime.authFilePath))
    )
      return;
    await this.writeGlobalAuthFileAndCommit({
      authFilePath: runtime.authFilePath,
      targetAuthFile: validated.authFile,
      expectedBeforeAuthFile: currentAuthFile,
      rollbackReason: 'pending_activation_stage',
      account: validated.account,
      commit: () =>
        writePendingCodexActivation({
          ...pending,
          blockedProcesses: blockers,
          appliedAt: Date.now(),
          ...this.readPendingAppliedAuthMarker({
            runtime,
            account: validated.account,
          }),
        }),
    });
  }

  private async finalizePendingActivation(input: {
    pending: CodexPendingRuntimeApply;
    runtime: CodexRuntimeEnvironment;
  }): Promise<void> {
    const { pending, runtime } = input;
    if (!runtime.authFilePath) {
      return;
    }

    const globalAuth = this.readGlobalAuthSnapshot(runtime.authFilePath);
    const authFile = globalAuth.authFile;
    const target = await this.readStoredActivationTarget(pending.recordId);
    if (!this.isAuthFileForActivationAccount(target.account, authFile)) {
      return;
    }

    await this.keepFresherGlobalAuthForActivation({
      runtime,
      account: target.account,
      targetAuthFile: target.authFile,
      targetLastRefreshedAt: target.account.lastRefreshedAt,
      globalAuthFile: authFile,
      globalMtimeMs: globalAuth.mtimeMs,
    });
    await this.verifyActivatedGlobalAuthReady({ runtime, account: target.account });
    const expectedActiveAccountId = await this.resolvePendingExpectedActiveAccountId(pending);
    await CodexAccountStore.setActiveIfCurrentMatches(pending.recordId, expectedActiveAccountId, {
      operationType: 'activate',
      reason: 'pending_activation_finalize',
    });
    await this.clearPendingCodexActivationBestEffort('pending activation finalization');
  }

  private async flushPendingActivationIfSafe(
    runtime: CodexRuntimeEnvironment | null,
  ): Promise<void> {
    return this.activationCoordinator.flushPendingActivationIfSafe(runtime);
  }

  async activateAccount(
    id: string,
    options?: {
      transaction?: { transactionId: string; expectedActiveAccountId?: string | null };
    },
  ): Promise<CodexAccountApplyResult> {
    return this.activationCoordinator.activateAccount(id, options);
  }

  async verifyActiveAccountReady(id: string): Promise<CodexCurrentStatus> {
    return this.activationCoordinator.verifyActiveAccountReady(id);
  }

  async deleteAccount(id: string): Promise<void> {
    return runWithCodexAuthOperationLock(async () => {
      const pending = await readPendingCodexActivation();
      if (pending && (pending.recordId === id || pending.expectedActiveAccountId === id))
        throw new Error('CODEX_PENDING_ACTIVATION_UNRESOLVED');
      await this.deleteInactiveAccount(id);
    });
  }

  private async deleteInactiveAccount(id: string): Promise<void> {
    try {
      const account = await CodexAccountStore.getAccount(id);
      await CodexAccountStore.removeAccount(id);
      if (account) {
        const removedPartition = removeCodexLoginPartition(
          getCodexIdentityKey({
            accountId: account.accountId,
            workspace: account.workspace,
          }),
        );
        if (removedPartition) {
          await clearCodexLoginBrowserPartition(removedPartition);
        }
      }
    } catch (error) {
      throw toCodexAccountStoreError(error, 'CODEX_ACCOUNT_POOL_UNAVAILABLE');
    }
  }
}
