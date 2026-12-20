import { logger } from '../../utils/logger';
import { CodexAccountStore } from '../codexAccountStore';
import { readCodexAuthFile } from '../codexAuth';
import { getCodexIdentityKey, isCodexTeamPlan } from '../codexIdentity';
import { hasRecoverableCodexLoginPartition } from '../codexLoginPartitionStore';
import { tryRecoverCodexAuthFromLoginPartition } from '../codexPartitionRecovery';
import { createCurrentStatusFromRuntimes, probeRuntimeStatusFromAuthFile } from './status';
import {
  getPreferredCodexEmail,
  getPreferredPersistedWorkspace,
  getResolvedCodexWorkspace,
} from './accountIdentity';
import type { CodexRuntimeEnvironment } from './types';
import type { CodexAccountRecord, CodexAuthFile, CodexCurrentStatus } from '../types';
import type { CodexAuthOperationType } from '../codexAuthOperationJournal';

interface ActiveGlobalAuthRefreshContext {
  codexHomePath: string;
  authFilePath: string;
}

interface PersistReadyProbeInput {
  account: CodexAccountRecord;
  authFile: CodexAuthFile;
  status: CodexCurrentStatus;
  refreshedAuthFile: CodexAuthFile | null;
  authOperationType?: CodexAuthOperationType;
  authOperationReason?: string;
}

export function getIdentityKeyForAccountRecord(account: CodexAccountRecord): string {
  return getCodexIdentityKey({ accountId: account.accountId, workspace: account.workspace });
}

function isAuthFileForAccount(
  account: CodexAccountRecord,
  authFile: CodexAuthFile | null,
): authFile is CodexAuthFile {
  return Boolean(authFile?.tokens?.account_id && authFile.tokens.account_id === account.accountId);
}

function getAuthIdentityKeyForAccount(
  account: CodexAccountRecord,
  authFile: CodexAuthFile | null,
): string | null {
  if (!isAuthFileForAccount(account, authFile)) {
    return null;
  }
  const accountId = authFile.tokens?.account_id;
  if (!accountId) {
    return null;
  }
  const planType = account.snapshot?.session.planType ?? null;
  const derivedWorkspace = getResolvedCodexWorkspace(authFile, planType, account.email);
  if (isCodexTeamPlan(planType) && !derivedWorkspace) return null;
  const workspace = isCodexTeamPlan(planType)
    ? derivedWorkspace
    : getPreferredPersistedWorkspace({
        derivedWorkspace,
        existingWorkspace: account.workspace,
      });
  return getCodexIdentityKey({ accountId, workspace });
}

export function isAuthFileForAccountIdentity(
  account: CodexAccountRecord,
  authFile: CodexAuthFile | null,
): authFile is CodexAuthFile {
  return (
    getAuthIdentityKeyForAccount(account, authFile) === getIdentityKeyForAccountRecord(account)
  );
}

export function hasLoginPartitionRecoveryCandidate(account: CodexAccountRecord): boolean {
  try {
    return hasRecoverableCodexLoginPartition(getIdentityKeyForAccountRecord(account));
  } catch (error) {
    logger.warn('Failed to inspect a Codex login partition mapping.', error);
    return false;
  }
}

function hasEquivalentCodexAuth(candidates: CodexAuthFile[], authFile: CodexAuthFile): boolean {
  return candidates.some((candidate) => {
    if (candidate.tokens?.refresh_token && authFile.tokens?.refresh_token) {
      return candidate.tokens.refresh_token === authFile.tokens.refresh_token;
    }
    if (candidate.tokens?.access_token && authFile.tokens?.access_token) {
      return candidate.tokens.access_token === authFile.tokens.access_token;
    }
    return (
      candidate.tokens?.account_id !== undefined &&
      candidate.tokens?.account_id === authFile.tokens?.account_id &&
      candidate.last_refresh === authFile.last_refresh
    );
  });
}

export async function tryRecoverCodexAuth(input: {
  account: CodexAccountRecord;
  authFile: CodexAuthFile | null;
  runtime: CodexRuntimeEnvironment;
  activeGlobalAuth?: ActiveGlobalAuthRefreshContext;
  persistReadyProbeResult(input: PersistReadyProbeInput): Promise<CodexAccountRecord>;
}): Promise<CodexAccountRecord | null> {
  const candidates: CodexAuthFile[] = [];
  const globalAuthFile = input.activeGlobalAuth
    ? readCodexAuthFile(input.activeGlobalAuth.authFilePath)
    : null;
  if (input.activeGlobalAuth && isAuthFileForAccountIdentity(input.account, globalAuthFile)) {
    candidates.push(globalAuthFile);
  }

  const storedAuthFile = await CodexAccountStore.readAuthFile(input.account.id, {
    suppressExpectedSecurityLogs: true,
  }).catch(() => null);
  if (
    isAuthFileForAccountIdentity(input.account, storedAuthFile) &&
    !hasEquivalentCodexAuth(candidates, storedAuthFile)
  ) {
    candidates.push(storedAuthFile);
  }

  for (const candidateAuthFile of candidates) {
    const isGlobalCandidate = candidateAuthFile === globalAuthFile;
    const probe = await probeRuntimeStatusFromAuthFile({
      runtime: input.runtime,
      authFile: candidateAuthFile,
      getPreferredCodexEmail,
      codexHomePath:
        isGlobalCandidate && input.activeGlobalAuth
          ? input.activeGlobalAuth.codexHomePath
          : undefined,
      writeAuthFile: isGlobalCandidate ? false : undefined,
      refreshToken: false,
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
    if (status.session.state === 'ready') {
      return input.persistReadyProbeResult({
        account: input.account,
        authFile: candidateAuthFile,
        status,
        refreshedAuthFile: null,
        authOperationType: 'repair',
        authOperationReason: isGlobalCandidate
          ? 'recover_from_global_auth'
          : 'recover_from_stored_auth',
      });
    }
  }

  const partitionAuthFile = await tryRecoverCodexAuthFromLoginPartition({
    account: input.account,
    runtime: input.runtime,
  });
  if (partitionAuthFile) {
    const probe = await probeRuntimeStatusFromAuthFile({
      runtime: input.runtime,
      authFile: partitionAuthFile,
      getPreferredCodexEmail,
      writeAuthFile: undefined,
      refreshToken: false,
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
    if (status.session.state === 'ready') {
      return input.persistReadyProbeResult({
        account: input.account,
        authFile: partitionAuthFile,
        status,
        refreshedAuthFile: null,
        authOperationType: 'repair',
        authOperationReason: 'recover_from_login_partition',
      });
    }
  }
  return null;
}
