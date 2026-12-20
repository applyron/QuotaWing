import { getExternalGlobalCodexRuntimeState } from './processState';
import { getCodexAuthFileHash } from '../codexGlobalAuthCommit';
import { isCodexStorageUnavailableError } from '../codexStore/storage';
import { logger } from '../../utils/logger';
import { CodexAccountStore } from '../codexAccountStore';
import { getCodexPlanTypeHint, readCodexAuthFile, writeCodexAuthFile } from '../codexAuth';
import { shouldRefreshCodexManagedAuth, shouldReplaceStoredCodexAuth } from '../codexAuthFreshness';
import { getCodexIdentityKey, isCodexPersonalWorkspace, isCodexTeamPlan } from '../codexIdentity';
import { createCurrentStatusFromRuntimes, probeRuntimeStatusFromAuthFile } from './status';
import {
  getPreferredCodexEmail,
  getPreferredPersistedWorkspace,
  getResolvedCodexWorkspace,
  hasCodexWorkspaceChanged,
} from './accountIdentity';
import type { CodexRuntimeEnvironment } from './types';
import type { CodexAccountRecord, CodexAuthFile, CodexCurrentStatus } from '../types';
import type { CodexAuthOperationType } from '../codexAuthOperationJournal';
import {
  clearBackgroundRecoveryBackoff,
  createNonDestructiveStoredSnapshot,
  createReloginRequiredSnapshot,
  createStoredSnapshotFromAuthFile,
  getBackgroundCodexRefreshDecision,
  getBackgroundRecoveryBackoffUntil,
  markBackgroundRecoveryBackoff,
  shouldQuarantineAccountForRelogin,
  shouldSkipBackgroundAccountRefresh,
  toStoredSnapshot,
  type BackgroundCodexRefreshDecision,
} from './accountRefreshPolicy';
import {
  getIdentityKeyForAccountRecord,
  hasLoginPartitionRecoveryCandidate,
  isAuthFileForAccountIdentity,
  tryRecoverCodexAuth,
} from './accountRecovery';

interface ActiveGlobalAuthRefreshContext {
  codexHomePath: string;
  authFilePath: string;
}

interface RefreshAccountProbeContext {
  authFile: CodexAuthFile;
  codexHomePath?: string;
  writeAuthFile?: boolean;
}

export {
  getCodexDuplicateIdentityDetail,
  getPreferredCodexEmail,
  getPreferredPersistedWorkspace,
  getResolvedCodexWorkspace,
  hasCodexWorkspaceChanged,
} from './accountIdentity';

export {
  createNonDestructiveStoredSnapshot,
  createReloginRequiredSnapshot,
  createStoredSnapshotFromAuthFile,
  getBackgroundCodexRefreshDecision,
  resetBackgroundCodexRefreshStateForTests,
  shouldQuarantineAccountForRelogin,
  type BackgroundCodexRefreshDecision,
  type BackgroundCodexRefreshReason,
} from './accountRefreshPolicy';

function shouldRecoverFromCodexStoreError(error: unknown): boolean {
  if (isCodexStorageUnavailableError(error)) {
    return true;
  }

  if (!(error instanceof Error)) {
    return false;
  }

  return (
    error.message.includes('codex_accounts') ||
    error.message.includes('better-sqlite3') ||
    error.message.includes('keyring')
  );
}

export function toCodexAccountStoreError(
  error: unknown,
  code:
    | 'CODEX_ACCOUNT_STORE_UNAVAILABLE'
    | 'CODEX_ACCOUNT_SAVE_FAILED'
    | 'CODEX_ACCOUNT_POOL_UNAVAILABLE',
): Error {
  if (
    error instanceof Error &&
    (error.message.startsWith('CODEX_') ||
      error.message.startsWith('ERR_') ||
      error.message === 'ACTIVE_CODEX_ACCOUNT_DELETE_BLOCKED')
  ) {
    return error;
  }

  return new Error(code);
}

async function persistGlobalCodexSessionIfDifferent(input: {
  account: CodexAccountRecord;
  authFile: CodexAuthFile;
}): Promise<void> {
  if (
    !input.authFile.tokens?.account_id ||
    isAuthFileForAccountIdentity(input.account, input.authFile)
  ) {
    return;
  }

  await ensureCurrentDefaultSessionStored(input.authFile, {
    makeActive: false,
  }).catch((error) => {
    logger.warn(
      'Failed to preserve currently loaded global Codex auth during account refresh.',
      error,
    );
  });
}

async function persistReadyProbeResult(input: {
  account: CodexAccountRecord;
  authFile: CodexAuthFile;
  status: CodexCurrentStatus;
  refreshedAuthFile: CodexAuthFile | null;
  authOperationType?: CodexAuthOperationType;
  authOperationReason?: string;
}): Promise<CodexAccountRecord> {
  const { account, authFile, status } = input;
  if (
    status.session.state === 'ready' &&
    status.liveAccountIdentityKey !== getIdentityKeyForAccountRecord(account)
  ) {
    throw new Error('CODEX_AUTH_IDENTITY_MISMATCH');
  }
  const nextAuthFile =
    status.session.state === 'ready'
      ? (getSafeRefreshedAuthForAccount({
          account,
          refreshedAuthFile: input.refreshedAuthFile,
          status,
        }) ?? authFile)
      : authFile;
  const snapshot = createNonDestructiveStoredSnapshot(account, status);
  await CodexAccountStore.upsertAccount({
    existingId: account.id,
    email: getPreferredCodexEmail(nextAuthFile, status.session.email),
    label: account.label,
    accountId: nextAuthFile.tokens?.account_id ?? account.accountId,
    authMode: status.session.authMode ?? nextAuthFile.auth_mode,
    workspace: getPreferredPersistedWorkspace({
      derivedWorkspace: getResolvedCodexWorkspace(
        nextAuthFile,
        status.session.planType,
        status.session.email,
      ),
      existingWorkspace: account.workspace,
    }),
    authFile: nextAuthFile,
    snapshot,
    makeActive: account.isActive,
    authOperationType: input.authOperationType ?? 'refresh',
    authOperationReason: input.refreshedAuthFile
      ? 'persist_ready_probe_refreshed_auth'
      : (input.authOperationReason ?? 'persist_ready_probe_snapshot'),
  });

  const refreshed = await CodexAccountStore.getAccount(account.id);
  if (!refreshed) {
    throw new Error('CODEX_ACCOUNT_NOT_FOUND');
  }

  return refreshed;
}

async function prepareActiveGlobalRefreshContext(input: {
  account: CodexAccountRecord;
  authFile: CodexAuthFile;
  activeGlobalAuth: ActiveGlobalAuthRefreshContext;
  allowGlobalAuthRepair?: boolean;
}): Promise<RefreshAccountProbeContext | null> {
  const { account, activeGlobalAuth } = input;
  const globalAuthFile = readCodexAuthFile(activeGlobalAuth.authFilePath);

  if (globalAuthFile && !isAuthFileForAccountIdentity(account, globalAuthFile)) {
    await persistGlobalCodexSessionIfDifferent({ account, authFile: globalAuthFile });
    logger.info(
      'Skipping active Codex account refresh because global auth belongs to a different account.',
    );
    return null;
  }

  if (
    input.allowGlobalAuthRepair === true &&
    isAuthFileForAccountIdentity(account, input.authFile) &&
    shouldReplaceStoredCodexAuth({
      existingAuthFile: globalAuthFile,
      nextAuthFile: input.authFile,
      existingLastRefreshedAt: null,
      nextLastRefreshedAt: account.lastRefreshedAt,
    })
  ) {
    const state = await getExternalGlobalCodexRuntimeState({
      globalCodexHomePath: activeGlobalAuth.codexHomePath,
    });
    if (
      state.inspectionFailed ||
      state.isBusy ||
      getCodexAuthFileHash(readCodexAuthFile(activeGlobalAuth.authFilePath)) !==
        getCodexAuthFileHash(globalAuthFile)
    )
      return null;
    writeCodexAuthFile(input.authFile, activeGlobalAuth.authFilePath);
    return {
      authFile: input.authFile,
      codexHomePath: activeGlobalAuth.codexHomePath,
      writeAuthFile: false,
    };
  }

  if (globalAuthFile) {
    return {
      authFile: globalAuthFile,
      codexHomePath: activeGlobalAuth.codexHomePath,
      writeAuthFile: false,
    };
  }

  logger.info('Skipping active Codex account refresh because global auth is missing.');
  return null;
}

function getSafeRefreshedAuthForAccount(input: {
  account: CodexAccountRecord;
  refreshedAuthFile: CodexAuthFile | null;
  status: CodexCurrentStatus;
}): CodexAuthFile | null {
  const { account, refreshedAuthFile, status } = input;
  if (!refreshedAuthFile?.tokens?.account_id) {
    return null;
  }

  const workspace = getPreferredPersistedWorkspace({
    derivedWorkspace: getResolvedCodexWorkspace(
      refreshedAuthFile,
      status.session.planType,
      status.session.email,
    ),
    existingWorkspace: account.workspace,
  });
  const refreshedIdentityKey = getCodexIdentityKey({
    accountId: refreshedAuthFile.tokens.account_id,
    workspace,
  });

  return refreshedIdentityKey === getIdentityKeyForAccountRecord(account)
    ? refreshedAuthFile
    : null;
}

export async function syncCurrentSessionIntoPool(
  status: CodexCurrentStatus,
  authFile: CodexAuthFile,
): Promise<void> {
  if (status.session.state !== 'ready' || !authFile.tokens?.account_id) {
    return;
  }

  try {
    const workspace = getPreferredPersistedWorkspace({
      derivedWorkspace: getResolvedCodexWorkspace(
        authFile,
        status.session.planType,
        status.session.email,
      ),
    });
    const existingAccount = await CodexAccountStore.getByIdentityKey(
      getCodexIdentityKey({
        accountId: authFile.tokens.account_id,
        workspace,
      }),
    );
    // Observe global Codex normally, but only refresh accounts already added by login.
    // An unknown global session is not an account-registration path.
    if (!existingAccount) return;
    await CodexAccountStore.upsertAccount({
      existingId: existingAccount.id,
      label: existingAccount.label,
      email: getPreferredCodexEmail(authFile, status.session.email),
      accountId: authFile.tokens.account_id,
      authMode: status.session.authMode ?? authFile.auth_mode,
      workspace,
      authFile,
      snapshot: existingAccount
        ? createNonDestructiveStoredSnapshot(existingAccount, status)
        : toStoredSnapshot(status),
      makeActive: true,
      authOperationType: 'refresh',
      authOperationReason: 'sync_current_session_into_pool',
    });
  } catch (error) {
    if (shouldRecoverFromCodexStoreError(error)) {
      logger.warn(
        'Codex account storage is unavailable during live session sync; continuing with live status only',
        error,
      );
      return;
    }

    throw error;
  }
}

export async function ensureCurrentDefaultSessionStored(
  authFile: CodexAuthFile | null,
  options?: {
    preferredStatus?: CodexCurrentStatus | null;
    makeActive?: boolean;
    requirePersistence?: boolean;
  },
): Promise<void> {
  if (!authFile?.tokens?.account_id) {
    return;
  }

  const preferredStatus = options?.preferredStatus ?? null;
  const planTypeHint = preferredStatus?.session.planType ?? getCodexPlanTypeHint(authFile);
  const snapshot = createStoredSnapshotFromAuthFile(authFile, preferredStatus);
  const workspace = getPreferredPersistedWorkspace({
    derivedWorkspace: getResolvedCodexWorkspace(
      authFile,
      planTypeHint,
      preferredStatus?.session.email,
    ),
  });

  try {
    const existingAccount = await CodexAccountStore.getByIdentityKey(
      getCodexIdentityKey({
        accountId: authFile.tokens.account_id,
        workspace,
      }),
    );
    // Observe global Codex normally, but only refresh accounts already added by login.
    // An unknown global session is not an account-registration path.
    if (!existingAccount) return;
    await CodexAccountStore.upsertAccount({
      existingId: existingAccount.id,
      label: existingAccount.label,
      email: getPreferredCodexEmail(authFile, preferredStatus?.session.email),
      accountId: authFile.tokens.account_id,
      authMode: preferredStatus?.session.authMode ?? authFile.auth_mode,
      workspace,
      authFile,
      snapshot:
        existingAccount && preferredStatus
          ? createNonDestructiveStoredSnapshot(existingAccount, preferredStatus)
          : existingAccount && !snapshot.quota && existingAccount.snapshot?.quota
            ? {
                ...snapshot,
                quota: { ...existingAccount.snapshot.quota, stale: true },
                quotaByLimitId: existingAccount.snapshot.quotaByLimitId,
              }
            : snapshot,
      makeActive: options?.makeActive ?? true,
      authOperationType: 'refresh',
      authOperationReason: 'ensure_current_default_session_stored',
    });
  } catch (error) {
    if (options?.requirePersistence) throw error;
    if (shouldRecoverFromCodexStoreError(error)) {
      logger.warn(
        'Codex account storage is unavailable while ensuring the current default session is present in the pool',
        error,
      );
      return;
    }

    throw error;
  }
}

export async function listAccounts(): Promise<CodexAccountRecord[]> {
  try {
    const accounts = await CodexAccountStore.listAccounts();
    return await Promise.all(
      accounts.map(async (account) => {
        const planType = account.snapshot?.session.planType ?? null;
        if (
          !isCodexTeamPlan(planType) ||
          (account.workspace &&
            !isCodexPersonalWorkspace(account.workspace) &&
            account.workspace.title)
        ) {
          return account;
        }

        try {
          const authFile = await CodexAccountStore.readAuthFile(account.id, {
            suppressExpectedSecurityLogs: true,
          });
          if (!authFile?.tokens?.account_id) {
            return account;
          }

          const workspace = getPreferredPersistedWorkspace({
            derivedWorkspace: getResolvedCodexWorkspace(authFile, planType, account.email),
            existingWorkspace: account.workspace,
          });
          if (!hasCodexWorkspaceChanged(account.workspace, workspace)) {
            return account;
          }

          try {
            return await CodexAccountStore.upsertAccount({
              existingId: account.id,
              email: getPreferredCodexEmail(authFile, account.email),
              label: account.label,
              accountId: authFile.tokens.account_id,
              authMode: account.authMode ?? authFile.auth_mode,
              workspace,
              authFile,
              snapshot: account.snapshot,
              makeActive: account.isActive,
              authOperationType: 'refresh',
              authOperationReason: 'reconcile_workspace_metadata',
            });
          } catch (error) {
            logger.warn('Failed to persist reconciled Codex workspace metadata', error);
            return {
              ...account,
              email: getPreferredCodexEmail(authFile, account.email),
              authMode: account.authMode ?? authFile.auth_mode,
              workspace,
            };
          }
        } catch (error) {
          logger.warn('Failed to reconcile stored Codex workspace metadata', error);
          return account;
        }
      }),
    );
  } catch (error) {
    if (shouldRecoverFromCodexStoreError(error)) {
      logger.warn(
        'Codex account storage is unavailable while listing accounts; returning an empty pool',
        error,
      );
      return [];
    }
    throw error;
  }
}

export async function persistNewCodexAccountFromAuthFile(input: {
  runtime: CodexRuntimeEnvironment;
  authFile: CodexAuthFile;
  expectedAccount?: CodexAccountRecord | null;
}): Promise<CodexAccountRecord> {
  if (!input.authFile.tokens?.account_id) {
    throw new Error('CODEX_AUTH_FILE_NOT_FOUND');
  }

  if (
    input.expectedAccount &&
    input.authFile.tokens.account_id !== input.expectedAccount.accountId
  ) {
    throw new Error('CODEX_RELOGIN_IDENTITY_MISMATCH');
  }

  const probe = await probeRuntimeStatusFromAuthFile({
    runtime: input.runtime,
    authFile: input.authFile,
    getPreferredCodexEmail,
    refreshToken: false,
  });
  if (probe.status.session.state !== 'ready') {
    throw new Error('CODEX_LOGIN_AUTH_REFRESH_FAILED');
  }

  const persistedAuthFile = input.authFile;

  const status = createCurrentStatusFromRuntimes({
    runtimes: [probe.status],
    activeRuntimeId: input.runtime.id,
    requiresRuntimeSelection: false,
    hasRuntimeMismatch: false,
    pendingRuntimeApply: null,
    isProcessRunning: false,
    fromCache: false,
  });
  const workspace = getPreferredPersistedWorkspace({
    derivedWorkspace: getResolvedCodexWorkspace(
      persistedAuthFile,
      status.session.planType,
      status.session.email,
    ),
    existingWorkspace: input.expectedAccount?.workspace,
  });
  if (
    input.expectedAccount &&
    getCodexIdentityKey({
      accountId: persistedAuthFile.tokens?.account_id ?? input.authFile.tokens.account_id,
      workspace,
    }) !== getIdentityKeyForAccountRecord(input.expectedAccount)
  ) {
    throw new Error('CODEX_RELOGIN_IDENTITY_MISMATCH');
  }

  const existingAccount = await CodexAccountStore.getByIdentityKey(
    getCodexIdentityKey({
      accountId: persistedAuthFile.tokens?.account_id ?? input.authFile.tokens.account_id,
      workspace,
    }),
  );

  try {
    return await CodexAccountStore.upsertAccount({
      existingId: input.expectedAccount?.id ?? existingAccount?.id,
      email: getPreferredCodexEmail(persistedAuthFile, status.session.email),
      label: existingAccount?.label ?? input.expectedAccount?.label,
      accountId: persistedAuthFile.tokens?.account_id ?? input.authFile.tokens.account_id,
      authMode: status.session.authMode ?? persistedAuthFile.auth_mode,
      workspace,
      authFile: persistedAuthFile,
      snapshot: toStoredSnapshot(status),
      makeActive: existingAccount?.isActive ?? input.expectedAccount?.isActive ?? false,
      authOperationType: 'login',
      authOperationReason: input.expectedAccount ? 'relogin_completed' : 'login_completed',
    });
  } catch (error) {
    if (shouldRecoverFromCodexStoreError(error)) {
      throw toCodexAccountStoreError(error, 'CODEX_ACCOUNT_STORE_UNAVAILABLE');
    }

    throw toCodexAccountStoreError(error, 'CODEX_ACCOUNT_SAVE_FAILED');
  }
}

export async function refreshAccount(input: {
  id: string;
  runtime: CodexRuntimeEnvironment;
  options?: { suppressExpectedSecurityLogs?: boolean };
  forceTokenRefresh?: boolean;
  refreshIfStale?: boolean;
  activeGlobalAuth?: ActiveGlobalAuthRefreshContext;
  allowActiveGlobalTokenRefresh?: boolean;
  allowGlobalAuthRepair?: boolean;
  allowPartitionRecoveryWithoutStoredAuth?: boolean;
}): Promise<CodexAccountRecord> {
  try {
    const account = await CodexAccountStore.getAccount(input.id);
    if (!account) {
      throw new Error('CODEX_ACCOUNT_NOT_FOUND');
    }

    const authFile = await CodexAccountStore.readAuthFile(input.id, {
      suppressExpectedSecurityLogs: input.options?.suppressExpectedSecurityLogs,
    });
    if (!authFile?.tokens?.account_id) {
      if (input.allowPartitionRecoveryWithoutStoredAuth === true) {
        const recovered = await tryRecoverCodexAuth({
          account,
          authFile: null,
          runtime: input.runtime,
          activeGlobalAuth: input.activeGlobalAuth,
          persistReadyProbeResult,
        });
        if (recovered) {
          return recovered;
        }

        await CodexAccountStore.updateSnapshot(account.id, createReloginRequiredSnapshot(account), {
          reason: 'quarantine_missing_auth_unrecoverable',
        });
        const refreshed = await CodexAccountStore.getAccount(account.id);
        if (!refreshed) {
          throw new Error('CODEX_ACCOUNT_NOT_FOUND');
        }
        return refreshed;
      }

      throw new Error('CODEX_AUTH_FILE_NOT_FOUND');
    }

    const probeContext = input.activeGlobalAuth
      ? await prepareActiveGlobalRefreshContext({
          account,
          authFile,
          activeGlobalAuth: input.activeGlobalAuth,
          allowGlobalAuthRepair: input.allowGlobalAuthRepair,
        })
      : {
          authFile,
          codexHomePath: undefined,
          writeAuthFile: undefined,
        };

    if (!probeContext) {
      return account;
    }

    const tokenRefreshRequested =
      input.forceTokenRefresh === true ||
      (input.refreshIfStale === true && shouldRefreshCodexManagedAuth(probeContext.authFile));
    const shouldRefreshStoredToken =
      tokenRefreshRequested &&
      (!input.activeGlobalAuth || input.allowActiveGlobalTokenRefresh === true);
    const probe = await probeRuntimeStatusFromAuthFile({
      runtime: input.runtime,
      authFile: probeContext.authFile,
      getPreferredCodexEmail,
      codexHomePath: probeContext.codexHomePath,
      writeAuthFile: probeContext.writeAuthFile,
      refreshToken: shouldRefreshStoredToken,
    });
    const status = createCurrentStatusFromRuntimes({
      runtimes: [probe.status],
      activeRuntimeId: input.runtime.id,
      requiresRuntimeSelection: false,
      hasRuntimeMismatch: false,
      pendingRuntimeApply: null,
      isProcessRunning: false,
      fromCache: false,
    });
    if (status.session.state !== 'ready') {
      if (probe.authError && shouldQuarantineAccountForRelogin(new Error(probe.authError))) {
        const recovered = await tryRecoverCodexAuth({
          account,
          authFile,
          runtime: input.runtime,
          activeGlobalAuth: input.activeGlobalAuth,
          persistReadyProbeResult,
        });
        if (recovered) {
          return recovered;
        }

        await CodexAccountStore.updateSnapshot(account.id, createReloginRequiredSnapshot(account), {
          reason: 'quarantine_after_failed_recovery',
          errorMessage: probe.authError,
        });
        const refreshed = await CodexAccountStore.getAccount(account.id);
        if (!refreshed) {
          throw new Error('CODEX_ACCOUNT_NOT_FOUND');
        }
        return refreshed;
      }

      const snapshot = createNonDestructiveStoredSnapshot(account, status);
      await CodexAccountStore.updateSnapshot(account.id, snapshot, {
        reason: 'non_ready_probe_result_synced',
        errorMessage: probe.authError,
      });
      const refreshed = await CodexAccountStore.getAccount(account.id);
      if (!refreshed) {
        throw new Error('CODEX_ACCOUNT_NOT_FOUND');
      }
      return refreshed;
    }

    return persistReadyProbeResult({
      account,
      authFile: probeContext.authFile,
      status,
      refreshedAuthFile: shouldRefreshStoredToken ? probe.refreshedAuthFile : null,
    });
  } catch (error) {
    throw toCodexAccountStoreError(error, 'CODEX_ACCOUNT_POOL_UNAVAILABLE');
  }
}

async function refreshStoredQuota(
  runtime: CodexRuntimeEnvironment,
  account: CodexAccountRecord,
  authFile: CodexAuthFile | null,
) {
  if (!isAuthFileForAccountIdentity(account, authFile))
    throw new Error('CODEX_AUTH_IDENTITY_MISMATCH');
  // Omitting codexHomePath isolates the probe in a temporary home. Never apply
  // its auth file or change the active account during a scheduled quota read.
  const { status, authError } = await probeRuntimeStatusFromAuthFile({
    runtime,
    authFile,
    getPreferredCodexEmail,
    refreshToken: false,
  });
  if (
    status.session.state === 'ready' &&
    status.liveAccountIdentityKey !== getIdentityKeyForAccountRecord(account)
  ) {
    throw new Error('CODEX_AUTH_IDENTITY_MISMATCH');
  }
  if (authError && shouldQuarantineAccountForRelogin(new Error(authError)))
    throw new Error(authError);
  if (status.session.state !== 'ready' || !status.quota) throw new Error('CODEX_QUOTA_UNAVAILABLE');
  await CodexAccountStore.updateSnapshot(
    account.id,
    {
      session: status.session,
      quota: status.quota,
      quotaByLimitId: status.quotaByLimitId,
      lastUpdatedAt: status.lastUpdatedAt,
    },
    { reason: 'background_quota_refresh' },
  );
}

export async function refreshAllAccounts(
  runtime: CodexRuntimeEnvironment,
  options?: {
    background?: boolean;
    includeInactive?: boolean;
    includeActive?: boolean;
    forceTokenRefresh?: boolean;
    refreshStaleTokens?: boolean;
    activeGlobalAuth?: ActiveGlobalAuthRefreshContext;
    allowActiveGlobalTokenRefresh?: boolean;
    allowGlobalAuthRepair?: boolean;
  },
): Promise<CodexAccountRecord[]> {
  let accounts: CodexAccountRecord[];
  try {
    accounts = await CodexAccountStore.listAccounts();
  } catch (error) {
    throw toCodexAccountStoreError(error, 'CODEX_ACCOUNT_POOL_UNAVAILABLE');
  }

  for (const account of accounts) {
    if (options?.includeInactive === false && !account.isActive) {
      continue;
    }

    if (options?.includeActive === false && account.isActive) {
      continue;
    }

    let backgroundDecision: BackgroundCodexRefreshDecision | null = null;
    let storedAuthFile: CodexAuthFile | null = null;
    if (options?.background === true && options.refreshStaleTokens === true) {
      storedAuthFile = await CodexAccountStore.readAuthFile(account.id, {
        suppressExpectedSecurityLogs: true,
      }).catch(() => null);
      backgroundDecision = getBackgroundCodexRefreshDecision({
        account,
        authFile: storedAuthFile,
        hasPartitionRecoveryCandidate: hasLoginPartitionRecoveryCandidate(account),
        reloginRecoveryBackoffUntilMs: getBackgroundRecoveryBackoffUntil(account.id),
      });

      if (!backgroundDecision.shouldRefresh) {
        logger.debug(`Skipping background Codex account refresh: ${backgroundDecision.reason}`);
        continue;
      }
    }

    try {
      if (backgroundDecision?.reason === 'quota_probe') {
        await refreshStoredQuota(runtime, account, storedAuthFile);
        clearBackgroundRecoveryBackoff(account.id);
        continue;
      }
      const refreshed = await refreshAccount({
        id: account.id,
        runtime,
        forceTokenRefresh:
          backgroundDecision?.forceTokenRefresh ??
          options?.forceTokenRefresh ??
          options?.background !== true,
        refreshIfStale: backgroundDecision?.refreshIfStale,
        activeGlobalAuth: account.isActive ? options?.activeGlobalAuth : undefined,
        allowActiveGlobalTokenRefresh: account.isActive
          ? options?.allowActiveGlobalTokenRefresh
          : undefined,
        allowGlobalAuthRepair: account.isActive ? options?.allowGlobalAuthRepair : undefined,
        allowPartitionRecoveryWithoutStoredAuth:
          backgroundDecision?.allowPartitionRecoveryWithoutStoredAuth,
        options: {
          suppressExpectedSecurityLogs: true,
        },
      });
      if (options?.background === true) {
        if (refreshed.snapshot?.session.state === 'requires_login') {
          markBackgroundRecoveryBackoff(account.id);
        } else if (refreshed.snapshot?.session.state === 'ready') {
          clearBackgroundRecoveryBackoff(account.id);
        }
      }
    } catch (error) {
      if (shouldQuarantineAccountForRelogin(error)) {
        try {
          await CodexAccountStore.updateSnapshot(
            account.id,
            createReloginRequiredSnapshot(account),
            {
              reason: 'quarantine_after_refresh_error',
              errorMessage: error instanceof Error ? error.message : String(error),
            },
          );
          if (options?.background === true) {
            markBackgroundRecoveryBackoff(account.id);
          }
          logger.warn(
            'A Codex account requires re-login; background refresh is suspended until the account is refreshed manually or re-imported.',
            error,
          );
        } catch (snapshotError) {
          logger.warn(
            'Failed to mark a Codex account as requiring re-login after refresh failure.',
            snapshotError,
          );
        }
        continue;
      }

      logger.warn('Failed to refresh a Codex account.', error);
      // Keep the last successful timestamp and values, but never present them as current.
      if (account.snapshot?.quota && !account.snapshot.quota.stale) {
        await CodexAccountStore.updateSnapshot(
          account.id,
          {
            ...account.snapshot,
            quota: { ...account.snapshot.quota, stale: true },
          },
          { reason: 'quota_refresh_failed' },
        ).catch((failure) => logger.warn('Failed to mark quota stale.', failure));
      }
    }
  }

  try {
    return await CodexAccountStore.listAccounts();
  } catch (error) {
    throw toCodexAccountStoreError(error, 'CODEX_ACCOUNT_POOL_UNAVAILABLE');
  }
}

export async function refreshActiveAccount(
  runtime: CodexRuntimeEnvironment,
  options?: { activeGlobalAuth?: ActiveGlobalAuthRefreshContext; refreshIfStale?: boolean },
): Promise<CodexAccountRecord | null> {
  let activeAccount: CodexAccountRecord | null;
  try {
    activeAccount = await CodexAccountStore.getActiveAccount();
  } catch (error) {
    throw toCodexAccountStoreError(error, 'CODEX_ACCOUNT_POOL_UNAVAILABLE');
  }

  if (!activeAccount) {
    return null;
  }

  if (shouldSkipBackgroundAccountRefresh(activeAccount)) {
    return activeAccount;
  }

  try {
    return await refreshAccount({
      id: activeAccount.id,
      runtime,
      activeGlobalAuth: options?.activeGlobalAuth,
      refreshIfStale: options?.refreshIfStale,
      allowActiveGlobalTokenRefresh: options?.refreshIfStale === true,
      options: {
        suppressExpectedSecurityLogs: true,
      },
    });
  } catch (error) {
    if (shouldQuarantineAccountForRelogin(error)) {
      await CodexAccountStore.updateSnapshot(
        activeAccount.id,
        createReloginRequiredSnapshot(activeAccount),
        {
          reason: 'quarantine_after_refresh_error',
          errorMessage: error instanceof Error ? error.message : String(error),
        },
      );
      return CodexAccountStore.getAccount(activeAccount.id);
    }

    logger.warn(`Failed to refresh active Codex account ${activeAccount.id}`, error);
    return activeAccount;
  }
}
