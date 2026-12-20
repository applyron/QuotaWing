import fs from 'fs';
import path from 'path';
import { CodexAccountStore } from './codexAccountStore';
import {
  decodeJwtClaims,
  getCodexEmailHint,
  getCodexPlanTypeHint,
  readCodexAuthFile,
  writeCodexAuthFile,
} from './codexAuth';
import { getCodexAccessTokenExpiryMs, hasUsableCodexAuth } from './codexAuthFreshness';
import { hashCodexTraceValue, traceCodexDiagnosticEvent } from './codexDiagnosticsTrace';
import { getCodexIdentityKey } from './codexIdentity';
import { recordCodexAuthOperation } from './codexAuthOperationJournal';
import {
  getPreferredCodexEmail,
  getPreferredPersistedWorkspace,
  getResolvedCodexWorkspace,
} from './codexAdapter/accountIdentity';
import { createReloginRequiredSnapshot } from './codexAdapter/accountPool';
import { readPendingCodexActivation } from './codexAdapter/pendingActivation';
import { getExternalGlobalCodexRuntimeState } from './codexAdapter/processState';
import { createGlobalCodexRuntimeEnvironment } from './codexAdapter/runtimeEnvironment';
import {
  probeRuntimeStatusFromAuthFile,
  type RuntimeStatusProbeResult,
} from './codexAdapter/status';
import { runWithCodexAuthOperationLock } from './codexAuthOperationLock';
import { tryRecoverCodexAuthFromLoginPartition } from './codexPartitionRecovery';
import type { CodexAccountRecord, CodexAppServerProcessFingerprint, CodexAuthFile } from './types';

type CodexAuthRepairStatus =
  | 'healthy'
  | 'synced'
  | 'restored'
  | 'ignored_external_writer_active'
  | 'partition_recovered'
  | 'requires_login_after_all_recovery_failed'
  | 'manual_logout_respected'
  | 'conflict_requires_user_choice'
  | 'no_active_account'
  | 'stored_auth_missing'
  | 'stored_auth_unusable'
  | 'identity_mismatch'
  | 'global_auth_present'
  | 'sync_failed'
  | 'restore_failed';

interface CodexAuthRepairResult {
  status: CodexAuthRepairStatus;
  authPath: string;
  reason: string;
  restored: boolean;
  skippedByBackoff?: boolean;
  errorMessage?: string;
}

interface CodexAuthFileStatSummary {
  fileExists: boolean;
  size: number | null;
  mtimeMs: number | null;
}

const RESTORE_ATTEMPT_BACKOFF_MS = 5_000;
const restoreAttemptsByPath = new Map<string, { fingerprint: string; attemptedAt: number }>();

function getJwtExpirationMs(token: string | null | undefined): number | null {
  const claims = decodeJwtClaims(token);
  const exp = claims?.exp;
  return typeof exp === 'number' && Number.isFinite(exp) ? exp * 1000 : null;
}

export function readCodexAuthFileStatForTrace(authPath: string): CodexAuthFileStatSummary {
  try {
    const stat = fs.statSync(authPath);
    return {
      fileExists: true,
      size: stat.size,
      mtimeMs: stat.mtimeMs,
    };
  } catch {
    return {
      fileExists: false,
      size: null,
      mtimeMs: null,
    };
  }
}

export function summarizeCodexAuthFileForTrace(
  authFile: CodexAuthFile | null,
): Record<string, unknown> {
  if (!authFile) {
    return {
      exists: false,
    };
  }

  return {
    exists: true,
    usable: hasUsableCodexAuth(authFile),
    authMode: authFile.auth_mode ?? null,
    accountIdHash: hashCodexTraceValue(authFile.tokens?.account_id ?? null),
    emailHash: hashCodexTraceValue(getCodexEmailHint(authFile)),
    hasAccessToken: Boolean(authFile.tokens?.access_token),
    hasRefreshToken: Boolean(authFile.tokens?.refresh_token),
    accessTokenHash: hashCodexTraceValue(authFile.tokens?.access_token ?? null),
    refreshTokenHash: hashCodexTraceValue(authFile.tokens?.refresh_token ?? null),
    accessTokenExpiresAt: getCodexAccessTokenExpiryMs(authFile),
    idTokenExpiresAt: getJwtExpirationMs(authFile.tokens?.id_token),
    lastRefresh: authFile.last_refresh ?? null,
    hasApiKey: Boolean(authFile.OPENAI_API_KEY),
  };
}

function getAccountIdentityKey(account: CodexAccountRecord): string {
  return getCodexIdentityKey({
    accountId: account.accountId,
    workspace: account.workspace,
  });
}

function getAuthIdentityKeyForAccount(
  account: CodexAccountRecord,
  authFile: CodexAuthFile | null,
): string | null {
  if (!authFile?.tokens?.account_id) {
    return null;
  }

  const accountId = authFile.tokens.account_id.trim();
  if (!accountId || accountId !== account.accountId) {
    return null;
  }

  const planType = account.snapshot?.session.planType ?? getCodexPlanTypeHint(authFile);
  const workspace = getPreferredPersistedWorkspace({
    derivedWorkspace: getResolvedCodexWorkspace(authFile, planType, account.email),
    existingWorkspace: account.workspace,
  });

  return getCodexIdentityKey({
    accountId,
    workspace,
  });
}

function getInvalidAuthFingerprint(authPath: string): string {
  const stat = readCodexAuthFileStatForTrace(authPath);
  return stat.fileExists ? `invalid:${stat.size}:${stat.mtimeMs}` : 'missing';
}

function isBackedOff(authPath: string, fingerprint: string, now: number): boolean {
  const previous = restoreAttemptsByPath.get(authPath);
  return Boolean(
    previous &&
    previous.fingerprint === fingerprint &&
    now - previous.attemptedAt < RESTORE_ATTEMPT_BACKOFF_MS,
  );
}

function markRestoreAttempt(authPath: string, fingerprint: string, now: number): void {
  restoreAttemptsByPath.set(authPath, { fingerprint, attemptedAt: now });
}

function clearRestoreAttempt(authPath: string): void {
  restoreAttemptsByPath.delete(authPath);
}

function traceRepairCheck(input: {
  authPath: string;
  reason: string;
  globalAuthFile: CodexAuthFile | null;
}): void {
  traceCodexDiagnosticEvent({
    source: 'codex-auth-file',
    event: 'repair_check',
    reason: input.reason,
    authPath: input.authPath,
    ...readCodexAuthFileStatForTrace(input.authPath),
    globalAuthSummary: summarizeCodexAuthFileForTrace(input.globalAuthFile),
  });
}

function traceRepairResult(input: {
  event:
    | 'repair_skipped'
    | 'repair_synced'
    | 'repair_restored'
    | 'repair_partition_recovered'
    | 'repair_failed';
  result: CodexAuthRepairResult;
  activeAccount?: CodexAccountRecord | null;
  storedAuthFile?: CodexAuthFile | null;
  expectedIdentityKey?: string | null;
  storedIdentityKey?: string | null;
  externalBlockers?: CodexAppServerProcessFingerprint[];
}): void {
  traceCodexDiagnosticEvent({
    source: 'codex-auth-file',
    event: input.event,
    reason: input.result.reason,
    status: input.result.status,
    authPath: input.result.authPath,
    restored: input.result.restored,
    skippedByBackoff: input.result.skippedByBackoff ?? false,
    errorMessage: input.result.errorMessage ?? null,
    ...readCodexAuthFileStatForTrace(input.result.authPath),
    activeAccountIdHash: hashCodexTraceValue(input.activeAccount?.accountId ?? null),
    expectedIdentityKeyHash: hashCodexTraceValue(input.expectedIdentityKey ?? null),
    storedIdentityKeyHash: hashCodexTraceValue(input.storedIdentityKey ?? null),
    storedAuthSummary: summarizeCodexAuthFileForTrace(input.storedAuthFile ?? null),
    externalBlockers:
      input.externalBlockers?.map((blocker) => ({
        pid: blocker.pid,
        ppid: blocker.ppid,
        startedAt: blocker.startedAt,
        kind: blocker.kind,
        codexHomeHash: hashCodexTraceValue(blocker.codexHome),
      })) ?? [],
  });
}

function buildResult(input: {
  status: CodexAuthRepairStatus;
  authPath: string;
  reason: string;
  restored?: boolean;
  skippedByBackoff?: boolean;
  errorMessage?: string;
}): CodexAuthRepairResult {
  return {
    status: input.status,
    authPath: input.authPath,
    reason: input.reason,
    restored: input.restored ?? input.status === 'restored',
    skippedByBackoff: input.skippedByBackoff,
    errorMessage: input.errorMessage,
  };
}

function isManualLogoutReason(reason: string): boolean {
  return /(?:^|[._:-])(?:manual[-_]?logout|logout)(?:$|[._:-])/i.test(reason);
}

function buildProbeFailureMessage(probe: RuntimeStatusProbeResult): string {
  if (probe.authError) {
    return probe.authError;
  }

  return `CODEX_AUTH_RESTORE_PROBE_NOT_READY:${probe.status.session.state}`;
}

function isProbeReadyForActiveAccount(input: {
  probe: RuntimeStatusProbeResult;
  expectedIdentityKey: string;
}): boolean {
  return (
    input.probe.status.session.state === 'ready' &&
    input.probe.status.liveAccountIdentityKey === input.expectedIdentityKey
  );
}

async function probeAuthFileForActiveAccount(input: {
  authPath: string;
  authFile: CodexAuthFile;
  expectedIdentityKey: string;
  codexHomePath?: string;
  writeAuthFile?: boolean;
}): Promise<{ ok: true; authFile: CodexAuthFile } | { ok: false; errorMessage: string }> {
  const runtime = createGlobalCodexRuntimeEnvironment();
  const probe = await probeRuntimeStatusFromAuthFile({
    runtime,
    authFile: input.authFile,
    getPreferredCodexEmail,
    codexHomePath: input.codexHomePath,
    writeAuthFile: input.writeAuthFile,
    refreshToken: false,
  });
  if (!isProbeReadyForActiveAccount({ probe, expectedIdentityKey: input.expectedIdentityKey })) {
    return { ok: false, errorMessage: buildProbeFailureMessage(probe) };
  }

  return {
    ok: true,
    authFile: probe.refreshedAuthFile ?? input.authFile,
  };
}

function writeAndVerifyGlobalAuthFile(input: {
  authPath: string;
  authFile: CodexAuthFile;
  activeAccount: CodexAccountRecord;
  expectedIdentityKey: string;
}): CodexAuthFile {
  const startedAt = Date.now();
  const beforeAuthFile = readCodexAuthFile(input.authPath);
  try {
    if (beforeAuthFile && hasUsableCodexAuth(beforeAuthFile))
      throw new Error('CODEX_EXTERNAL_AUTH_CHANGE');
    writeCodexAuthFile(input.authFile, input.authPath);
    const writtenAuthFile = readCodexAuthFile(input.authPath);
    const writtenIdentityKey = getAuthIdentityKeyForAccount(input.activeAccount, writtenAuthFile);
    const writtenAuthMtimeMs = readCodexAuthFileStatForTrace(input.authPath).mtimeMs;
    if (writtenIdentityKey !== input.expectedIdentityKey || !writtenAuthFile) {
      throw new Error('CODEX_AUTH_RESTORE_VERIFY_FAILED');
    }

    recordCodexAuthOperation({
      operationType: 'repair',
      outcome: 'success',
      accountId: input.activeAccount.accountId,
      identityKey: input.expectedIdentityKey,
      beforeAuthFile,
      afterAuthFile: writtenAuthFile,
      authMtimeMs: writtenAuthMtimeMs,
      startedAt,
      reason: 'guardian_global_auth_restore',
    });
    return writtenAuthFile;
  } catch (error) {
    recordCodexAuthOperation({
      operationType: 'repair',
      outcome: 'failure',
      accountId: input.activeAccount.accountId,
      identityKey: input.expectedIdentityKey,
      beforeAuthFile,
      afterAuthFile: readCodexAuthFile(input.authPath),
      authMtimeMs: readCodexAuthFileStatForTrace(input.authPath).mtimeMs,
      startedAt,
      reason: 'guardian_global_auth_restore',
      errorMessage: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
}

async function syncHealthyGlobalAuthForActiveAccount(input: {
  authPath: string;
  reason: string;
  globalAuthFile: CodexAuthFile;
}): Promise<CodexAuthRepairResult> {
  const { authPath, reason, globalAuthFile } = input;
  const activeAccount = await CodexAccountStore.getActiveAccount().catch(() => null);
  if (!activeAccount) {
    const result = buildResult({ status: 'healthy', authPath, reason });
    traceRepairResult({
      event: 'repair_skipped',
      result,
      activeAccount,
      storedAuthFile: globalAuthFile,
    });
    clearRestoreAttempt(authPath);
    return result;
  }

  const expectedIdentityKey = getAccountIdentityKey(activeAccount);
  const globalIdentityKey = getAuthIdentityKeyForAccount(activeAccount, globalAuthFile);
  if (globalIdentityKey !== expectedIdentityKey) {
    const hasDifferentTokenAccount = Boolean(
      globalAuthFile.tokens?.account_id &&
      globalAuthFile.tokens.account_id !== activeAccount.accountId,
    );
    const status =
      globalIdentityKey || hasDifferentTokenAccount ? 'conflict_requires_user_choice' : 'healthy';
    const result = buildResult({ status, authPath, reason });
    traceRepairResult({
      event: 'repair_skipped',
      result,
      activeAccount,
      storedAuthFile: globalAuthFile,
      expectedIdentityKey,
      storedIdentityKey: globalIdentityKey,
    });
    clearRestoreAttempt(authPath);
    return result;
  }

  if (activeAccount.snapshot?.session.state === 'requires_login') {
    const probe = await probeAuthFileForActiveAccount({
      authPath,
      authFile: globalAuthFile,
      expectedIdentityKey,
      codexHomePath: path.dirname(authPath),
      writeAuthFile: false,
    });
    if (!probe.ok) {
      return markRequiresLoginAfterAllRecoveryFailed({
        authPath,
        reason,
        activeAccount,
        storedAuthFile: globalAuthFile,
        expectedIdentityKey,
        storedIdentityKey: globalIdentityKey,
        errorMessage: probe.errorMessage,
      });
    }

    await CodexAccountStore.replaceAuthFile(activeAccount.id, probe.authFile, {
      operationType: 'refresh',
      reason: 'guardian_verified_relogin_global_auth',
    });
    const result = buildResult({ status: 'synced', authPath, reason });
    traceRepairResult({
      event: 'repair_synced',
      result,
      activeAccount,
      storedAuthFile: probe.authFile,
      expectedIdentityKey,
      storedIdentityKey: globalIdentityKey,
    });
    clearRestoreAttempt(authPath);
    return result;
  }

  try {
    await CodexAccountStore.replaceAuthFile(activeAccount.id, globalAuthFile, {
      operationType: 'refresh',
      reason: 'guardian_sync_healthy_global_auth',
    });
    const result = buildResult({ status: 'synced', authPath, reason });
    traceRepairResult({
      event: 'repair_synced',
      result,
      activeAccount,
      storedAuthFile: globalAuthFile,
      expectedIdentityKey,
      storedIdentityKey: globalIdentityKey,
    });
    clearRestoreAttempt(authPath);
    return result;
  } catch (error) {
    const result = buildResult({
      status: 'sync_failed',
      authPath,
      reason,
      errorMessage: error instanceof Error ? error.message : String(error),
    });
    traceRepairResult({
      event: 'repair_failed',
      result,
      activeAccount,
      storedAuthFile: globalAuthFile,
      expectedIdentityKey,
      storedIdentityKey: globalIdentityKey,
    });
    return result;
  }
}

async function markRequiresLoginAfterAllRecoveryFailed(input: {
  authPath: string;
  reason: string;
  activeAccount: CodexAccountRecord;
  storedAuthFile?: CodexAuthFile | null;
  expectedIdentityKey?: string | null;
  storedIdentityKey?: string | null;
  errorMessage?: string;
}): Promise<CodexAuthRepairResult> {
  try {
    await CodexAccountStore.updateSnapshot(
      input.activeAccount.id,
      createReloginRequiredSnapshot(input.activeAccount),
      { reason: `guardian_${input.reason}`, errorMessage: input.errorMessage },
    );
  } catch (error) {
    const result = buildResult({
      status: 'restore_failed',
      authPath: input.authPath,
      reason: input.reason,
      errorMessage: error instanceof Error ? error.message : String(error),
    });
    traceRepairResult({
      event: 'repair_failed',
      result,
      activeAccount: input.activeAccount,
      storedAuthFile: input.storedAuthFile,
      expectedIdentityKey: input.expectedIdentityKey,
      storedIdentityKey: input.storedIdentityKey,
    });
    return result;
  }

  const result = buildResult({
    status: 'requires_login_after_all_recovery_failed',
    authPath: input.authPath,
    reason: input.reason,
    errorMessage: input.errorMessage,
  });
  traceRepairResult({
    event: 'repair_failed',
    result,
    activeAccount: input.activeAccount,
    storedAuthFile: input.storedAuthFile,
    expectedIdentityKey: input.expectedIdentityKey,
    storedIdentityKey: input.storedIdentityKey,
  });
  return result;
}

async function repairBlocked(
  input: { authPath: string; reason: string },
  fingerprint?: string,
): Promise<CodexAuthRepairResult | null> {
  const state = await getExternalGlobalCodexRuntimeState({
    globalCodexHomePath: path.dirname(input.authPath),
  });
  if (state.inspectionFailed || state.isBusy)
    return buildResult({
      status: 'ignored_external_writer_active',
      authPath: input.authPath,
      reason: input.reason,
    });
  if (fingerprint !== undefined && fingerprint !== getInvalidAuthFingerprint(input.authPath)) {
    return buildResult({
      status: 'conflict_requires_user_choice',
      authPath: input.authPath,
      reason: input.reason,
    });
  }
  return null;
}

async function tryPartitionRecovery(input: {
  authPath: string;
  reason: string;
  activeAccount: CodexAccountRecord;
  expectedIdentityKey: string;
  storedAuthFile?: CodexAuthFile | null;
  storedIdentityKey?: string | null;
}): Promise<CodexAuthRepairResult | null> {
  const runtime = createGlobalCodexRuntimeEnvironment();
  const fingerprint = getInvalidAuthFingerprint(input.authPath);
  const blocked = await repairBlocked(input);
  if (blocked) return blocked;
  const recoveredAuthFile = await tryRecoverCodexAuthFromLoginPartition({
    account: input.activeAccount,
    runtime,
  });
  if (!recoveredAuthFile) {
    return null;
  }

  const recoveredIdentityKey = getAuthIdentityKeyForAccount(input.activeAccount, recoveredAuthFile);
  if (recoveredIdentityKey !== input.expectedIdentityKey) {
    return null;
  }

  try {
    const guard = await repairBlocked(input, fingerprint);
    if (guard) return guard;
    const restoredAuthFile = writeAndVerifyGlobalAuthFile({
      authPath: input.authPath,
      authFile: recoveredAuthFile,
      activeAccount: input.activeAccount,
      expectedIdentityKey: input.expectedIdentityKey,
    });
    const verified = await probeAuthFileForActiveAccount({
      authPath: input.authPath,
      authFile: restoredAuthFile,
      expectedIdentityKey: input.expectedIdentityKey,
      codexHomePath: path.dirname(input.authPath),
      writeAuthFile: false,
    });
    if (!verified.ok)
      return buildResult({
        status: 'restore_failed',
        authPath: input.authPath,
        reason: input.reason,
      });
    await CodexAccountStore.replaceAuthFile(input.activeAccount.id, verified.authFile, {
      operationType: 'repair',
      reason: 'guardian_partition_recovery',
    });
    clearRestoreAttempt(input.authPath);
    const result = buildResult({
      status: 'partition_recovered',
      authPath: input.authPath,
      reason: input.reason,
      restored: true,
    });
    traceRepairResult({
      event: 'repair_partition_recovered',
      result,
      activeAccount: input.activeAccount,
      storedAuthFile: restoredAuthFile,
      expectedIdentityKey: input.expectedIdentityKey,
      storedIdentityKey: recoveredIdentityKey,
    });
    return result;
  } catch (error) {
    return markRequiresLoginAfterAllRecoveryFailed({
      authPath: input.authPath,
      reason: input.reason,
      activeAccount: input.activeAccount,
      storedAuthFile: input.storedAuthFile,
      expectedIdentityKey: input.expectedIdentityKey,
      storedIdentityKey: input.storedIdentityKey,
      errorMessage: error instanceof Error ? error.message : String(error),
    });
  }
}

async function restoreStoredAuthWithProbe(input: {
  authPath: string;
  reason: string;
  now: number;
  activeAccount: CodexAccountRecord;
  storedAuthFile: CodexAuthFile;
  expectedIdentityKey: string;
  storedIdentityKey: string;
}): Promise<CodexAuthRepairResult | null> {
  const invalidFingerprint = getInvalidAuthFingerprint(input.authPath);
  if (isBackedOff(input.authPath, invalidFingerprint, input.now)) {
    const result = buildResult({
      status: 'restore_failed',
      authPath: input.authPath,
      reason: input.reason,
      skippedByBackoff: true,
      errorMessage: 'Codex auth restore attempt is temporarily backed off.',
    });
    traceRepairResult({
      event: 'repair_skipped',
      result,
      activeAccount: input.activeAccount,
      storedAuthFile: input.storedAuthFile,
      expectedIdentityKey: input.expectedIdentityKey,
      storedIdentityKey: input.storedIdentityKey,
    });
    return result;
  }

  const externalState = await getExternalGlobalCodexRuntimeState({
    globalCodexHomePath: path.dirname(input.authPath),
  });
  if (externalState.inspectionFailed || externalState.isBusy) {
    const result = buildResult({
      status: 'ignored_external_writer_active',
      authPath: input.authPath,
      reason: input.reason,
    });
    traceRepairResult({
      event: 'repair_skipped',
      result,
      activeAccount: input.activeAccount,
      storedAuthFile: input.storedAuthFile,
      expectedIdentityKey: input.expectedIdentityKey,
      storedIdentityKey: input.storedIdentityKey,
      externalBlockers: externalState.blockers,
    });
    return result;
  }

  markRestoreAttempt(input.authPath, invalidFingerprint, input.now);
  const probe = await probeAuthFileForActiveAccount({
    authPath: input.authPath,
    authFile: input.storedAuthFile,
    expectedIdentityKey: input.expectedIdentityKey,
  });
  if (!probe.ok) {
    return null;
  }

  try {
    const guard = await repairBlocked(input, invalidFingerprint);
    if (guard) return guard;
    const restoredAuthFile = writeAndVerifyGlobalAuthFile({
      authPath: input.authPath,
      authFile: probe.authFile,
      activeAccount: input.activeAccount,
      expectedIdentityKey: input.expectedIdentityKey,
    });
    const restoredProbe = await probeAuthFileForActiveAccount({
      authPath: input.authPath,
      authFile: restoredAuthFile,
      expectedIdentityKey: input.expectedIdentityKey,
      codexHomePath: path.dirname(input.authPath),
      writeAuthFile: false,
    });
    if (!restoredProbe.ok)
      return buildResult({
        status: 'restore_failed',
        authPath: input.authPath,
        reason: input.reason,
      });

    await CodexAccountStore.replaceAuthFile(input.activeAccount.id, restoredProbe.authFile, {
      operationType: 'repair',
      reason: 'guardian_stored_auth_restore',
    });
    clearRestoreAttempt(input.authPath);
    const result = buildResult({
      status: 'restored',
      authPath: input.authPath,
      reason: input.reason,
      restored: true,
    });
    traceRepairResult({
      event: 'repair_restored',
      result,
      activeAccount: input.activeAccount,
      storedAuthFile: restoredProbe.authFile,
      expectedIdentityKey: input.expectedIdentityKey,
      storedIdentityKey: input.storedIdentityKey,
    });
    return result;
  } catch (error) {
    const result = buildResult({
      status: 'restore_failed',
      authPath: input.authPath,
      reason: input.reason,
      errorMessage: error instanceof Error ? error.message : String(error),
    });
    traceRepairResult({
      event: 'repair_failed',
      result,
      activeAccount: input.activeAccount,
      storedAuthFile: input.storedAuthFile,
      expectedIdentityKey: input.expectedIdentityKey,
      storedIdentityKey: input.storedIdentityKey,
    });
    return result;
  }
}

async function evaluateAndRepairCodexAuthFileUnlocked(input: {
  authPath: string;
  reason: string;
  now: number;
}): Promise<CodexAuthRepairResult> {
  const { authPath, reason, now } = input;
  if (await readPendingCodexActivation())
    return buildResult({ status: 'conflict_requires_user_choice', authPath, reason });
  const globalAuthFile = readCodexAuthFile(authPath);
  traceRepairCheck({ authPath, reason, globalAuthFile });

  if (globalAuthFile) {
    if (hasUsableCodexAuth(globalAuthFile)) {
      return syncHealthyGlobalAuthForActiveAccount({ authPath, reason, globalAuthFile });
    }
  }

  if (isManualLogoutReason(reason)) {
    recordCodexAuthOperation({
      operationType: 'logout',
      outcome: 'success',
      beforeAuthFile: globalAuthFile,
      afterAuthFile: null,
      authMtimeMs: readCodexAuthFileStatForTrace(authPath).mtimeMs,
      reason,
    });
    const result = buildResult({ status: 'manual_logout_respected', authPath, reason });
    traceRepairResult({ event: 'repair_skipped', result });
    clearRestoreAttempt(authPath);
    return result;
  }

  const activeAccount = await CodexAccountStore.getActiveAccount().catch(() => null);
  if (!activeAccount) {
    const result = buildResult({ status: 'no_active_account', authPath, reason });
    traceRepairResult({ event: 'repair_skipped', result });
    return result;
  }

  const storedAuthFile = await CodexAccountStore.readAuthFile(activeAccount.id, {
    suppressExpectedSecurityLogs: true,
  });
  const expectedIdentityKey = getAccountIdentityKey(activeAccount);

  if (!storedAuthFile) {
    const recovered = await tryPartitionRecovery({
      authPath,
      reason,
      activeAccount,
      expectedIdentityKey,
      storedAuthFile,
    });
    if (recovered) {
      return recovered;
    }

    return markRequiresLoginAfterAllRecoveryFailed({
      authPath,
      reason,
      activeAccount,
      storedAuthFile,
      expectedIdentityKey,
      errorMessage: 'CODEX_STORED_AUTH_MISSING',
    });
  }

  if (!hasUsableCodexAuth(storedAuthFile)) {
    const recovered = await tryPartitionRecovery({
      authPath,
      reason,
      activeAccount,
      expectedIdentityKey,
      storedAuthFile,
    });
    if (recovered) {
      return recovered;
    }

    return markRequiresLoginAfterAllRecoveryFailed({
      authPath,
      reason,
      activeAccount,
      storedAuthFile,
      expectedIdentityKey,
      errorMessage: 'CODEX_STORED_AUTH_UNUSABLE',
    });
  }

  const storedIdentityKey = getAuthIdentityKeyForAccount(activeAccount, storedAuthFile);
  if (storedIdentityKey !== expectedIdentityKey) {
    const result = buildResult({ status: 'identity_mismatch', authPath, reason });
    traceRepairResult({
      event: 'repair_skipped',
      result,
      activeAccount,
      storedAuthFile,
      expectedIdentityKey,
      storedIdentityKey,
    });
    return result;
  }

  const restored = await restoreStoredAuthWithProbe({
    authPath,
    reason,
    now,
    activeAccount,
    storedAuthFile,
    expectedIdentityKey,
    storedIdentityKey,
  });
  if (restored) {
    return restored;
  }

  const recovered = await tryPartitionRecovery({
    authPath,
    reason,
    activeAccount,
    expectedIdentityKey,
    storedAuthFile,
    storedIdentityKey,
  });
  if (recovered) {
    return recovered;
  }

  return markRequiresLoginAfterAllRecoveryFailed({
    authPath,
    reason,
    activeAccount,
    storedAuthFile,
    expectedIdentityKey,
    storedIdentityKey,
    errorMessage: 'CODEX_AUTH_RESTORE_AND_RECOVERY_FAILED',
  });
}

export async function evaluateAndRepairCodexAuthFile(input: {
  authPath: string;
  reason: string;
  now?: number;
}): Promise<CodexAuthRepairResult> {
  return runWithCodexAuthOperationLock(() =>
    evaluateAndRepairCodexAuthFileUnlocked({
      authPath: input.authPath,
      reason: input.reason,
      now: input.now ?? Date.now(),
    }),
  );
}

export function resetCodexAuthGuardianForTesting(): void {
  restoreAttemptsByPath.clear();
}
