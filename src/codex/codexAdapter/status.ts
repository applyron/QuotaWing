import fsp from 'fs/promises';
import os from 'os';
import path from 'path';
import { logger } from '../../utils/logger';
import { CodexAppServerClient } from '../codexAppServerClient';
import { normalizeCodexServiceTier } from '../codexMetadata';
import {
  getCodexAuthFilePath,
  getCodexPlanTypeHint,
  readCodexAuthFile,
  writeCodexAuthFile,
} from '../codexAuth';
import { isTerminalCodexAuthError } from '../codexAuthErrors';
import { CodexCurrentStatusSchema } from '../schemas';
import { normalizeRateLimitsSnapshot } from './quotaSnapshot';
import { CACHE_KEY } from './constants';
import { getLiveCodexAccountIdentityKey } from './accountIdentity';
import { getLocalCodexSetting, setLocalCodexSetting } from './localSettings';
import type { CodexRuntimeEnvironment } from './types';
import type {
  CodexAuthFile,
  CodexPendingRuntimeApply,
  CodexRuntimeId,
  CodexRuntimeStatus,
  CodexCurrentStatus,
  CodexInstallationStatus,
  CodexSessionSnapshot,
} from '../types';

export interface RuntimeStatusProbeResult {
  status: CodexRuntimeStatus;
  refreshedAuthFile: CodexAuthFile | null;
  authError: string | null;
}

export function buildUnavailableSession(
  state: CodexSessionSnapshot['state'],
  options?: Partial<CodexSessionSnapshot>,
): CodexSessionSnapshot {
  return {
    state,
    accountType: null,
    authMode: null,
    email: null,
    planType: null,
    requiresOpenaiAuth: state !== 'ready',
    serviceTier: null,
    agentMode: null,
    lastUpdatedAt: Date.now(),
    ...options,
  };
}

export function normalizeCodexAuthMode(value: unknown): CodexSessionSnapshot['authMode'] {
  if (value === 'chatgpt' || value === 'apikey' || value === 'chatgptAuthTokens') {
    return value;
  }

  if (value === 'apiKey') {
    return 'apikey';
  }

  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (normalized === 'chatgpt') {
      return 'chatgpt';
    }
    if (normalized === 'apikey' || normalized === 'api_key' || normalized === 'api-key') {
      return 'apikey';
    }
    if (
      normalized === 'chatgptauthtokens' ||
      normalized === 'chatgpt_auth_tokens' ||
      normalized === 'chatgpt-auth-tokens'
    ) {
      return 'chatgptAuthTokens';
    }
  }

  return null;
}

export function createRuntimeStatusSnapshot(
  runtime: CodexRuntimeEnvironment,
  status: Omit<CodexRuntimeStatus, 'id' | 'displayName'>,
): CodexRuntimeStatus {
  return {
    id: runtime.id,
    displayName: runtime.displayName,
    ...status,
  };
}

export function createUnavailableRuntimeStatus(
  runtime: CodexRuntimeEnvironment,
  reason: CodexInstallationStatus['reason'],
): CodexRuntimeStatus {
  const lastUpdatedAt = Date.now();
  return createRuntimeStatusSnapshot(runtime, {
    installation: runtime.installation,
    session: buildUnavailableSession(reason === 'not_signed_in' ? 'requires_login' : 'unavailable'),
    liveAccountIdentityKey: null,
    quota: null,
    quotaByLimitId: null,
    authFilePath: runtime.authFilePath,
    stateDbPath: runtime.stateDbPath,
    storagePath: runtime.storagePath,
    authLastUpdatedAt: runtime.authLastUpdatedAt,
    extensionStateUpdatedAt: runtime.extensionStateUpdatedAt,
    lastUpdatedAt,
  });
}

function getPreferredTopLevelStatus(
  runtimes: CodexRuntimeStatus[],
  activeRuntimeId: CodexRuntimeId | null,
): CodexRuntimeStatus | null {
  if (activeRuntimeId) {
    const activeRuntime = runtimes.find((runtime) => runtime.id === activeRuntimeId);
    if (activeRuntime) {
      return activeRuntime;
    }
  }

  return runtimes.find((runtime) => runtime.installation.available) ?? runtimes[0] ?? null;
}

export function getMergedInstallationStatus(
  runtimes: CodexRuntimeStatus[],
  activeRuntimeId: CodexRuntimeId | null,
): CodexInstallationStatus {
  const preferredRuntime = getPreferredTopLevelStatus(runtimes, activeRuntimeId);
  if (preferredRuntime) {
    return preferredRuntime.installation;
  }

  return {
    platformSupported: true,
    available: false,
    reason: 'codex_cli_not_found',
    idePath: null,
    ideVersion: null,
    extensionPath: null,
    extensionVersion: null,
    codexCliPath: null,
    extensionId: null,
  };
}

export function createCurrentStatusFromRuntimes(input: {
  runtimes: CodexRuntimeStatus[];
  activeRuntimeId: CodexRuntimeId | null;
  requiresRuntimeSelection: boolean;
  hasRuntimeMismatch: boolean;
  pendingRuntimeApply: CodexPendingRuntimeApply | null;
  isProcessRunning: boolean;
  fromCache: boolean;
}): CodexCurrentStatus {
  const topLevelRuntime = getPreferredTopLevelStatus(input.runtimes, input.activeRuntimeId);
  const lastUpdatedAt = topLevelRuntime?.lastUpdatedAt ?? Date.now();

  return {
    installation: getMergedInstallationStatus(input.runtimes, input.activeRuntimeId),
    session: topLevelRuntime?.session ?? buildUnavailableSession('unavailable'),
    liveAccountIdentityKey: topLevelRuntime?.liveAccountIdentityKey ?? null,
    quota: topLevelRuntime?.quota ?? null,
    quotaByLimitId: topLevelRuntime?.quotaByLimitId ?? null,
    isProcessRunning: input.isProcessRunning,
    lastUpdatedAt,
    fromCache: input.fromCache,
    activeRuntimeId: input.activeRuntimeId,
    requiresRuntimeSelection: input.requiresRuntimeSelection,
    hasRuntimeMismatch: input.hasRuntimeMismatch,
    pendingRuntimeApply: input.pendingRuntimeApply,
    runtimes: input.runtimes,
  };
}

export function getRuntimeMismatch(): boolean {
  return false;
}

export function readCachedStatus(): CodexCurrentStatus | null {
  const cached = getLocalCodexSetting<unknown>(CACHE_KEY, null);
  const parsed = CodexCurrentStatusSchema.safeParse(cached);
  return parsed.success ? { ...parsed.data, fromCache: true } : null;
}

export function writeCachedStatus(status: CodexCurrentStatus): void {
  try {
    setLocalCodexSetting(CACHE_KEY, {
      ...status,
      fromCache: false,
    });
  } catch (error) {
    logger.warn('Failed to cache Codex status snapshot', error);
  }
}

export function createCodexClient(
  runtime: CodexRuntimeEnvironment,
  runtimeCodexHomePath: string,
): CodexAppServerClient {
  if (!runtime.codexCliExecutionPath) {
    throw new Error('CODEX_GLOBAL_CLI_UNAVAILABLE');
  }

  return new CodexAppServerClient(runtime.codexCliExecutionPath, {
    env: {
      CODEX_HOME: runtimeCodexHomePath,
    },
  });
}

export async function withTemporaryCodexHome<T>(
  _runtime: CodexRuntimeEnvironment,
  prefix: string,
  action: (codexHomePaths: { hostPath: string; runtimePath: string }) => Promise<T>,
): Promise<T> {
  const codexHome = await fsp.mkdtemp(path.join(os.tmpdir(), prefix));
  try {
    return await action({ hostPath: codexHome, runtimePath: codexHome });
  } finally {
    await fsp.rm(codexHome, { recursive: true, force: true }).catch(() => undefined);
  }
}

export async function waitForAuthFile(
  codexHomePath: string,
  timeoutMs = 5000,
): Promise<CodexAuthFile | null> {
  const authPath = getCodexAuthFilePath(codexHomePath);
  const startedAt = Date.now();

  while (Date.now() - startedAt < timeoutMs) {
    const authFile = readCodexAuthFile(authPath);
    if (authFile) {
      return authFile;
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }

  return null;
}

function getSafeRefreshedAuthFile(
  originalAuthFile: CodexAuthFile,
  candidateAuthFile: CodexAuthFile | null,
): CodexAuthFile | null {
  if (!candidateAuthFile) {
    return null;
  }

  if (originalAuthFile.tokens?.account_id) {
    return candidateAuthFile.tokens?.account_id === originalAuthFile.tokens.account_id
      ? candidateAuthFile
      : null;
  }

  if (originalAuthFile.OPENAI_API_KEY) {
    return candidateAuthFile.OPENAI_API_KEY === originalAuthFile.OPENAI_API_KEY
      ? candidateAuthFile
      : null;
  }

  return null;
}

export async function probeRuntimeStatusFromAuthFile(input: {
  runtime: CodexRuntimeEnvironment;
  authFile: CodexAuthFile | null;
  getPreferredCodexEmail: (authFile: CodexAuthFile, fallbackEmail?: string | null) => string | null;
  codexHomePath?: string;
  writeAuthFile?: boolean;
  refreshToken?: boolean;
}): Promise<RuntimeStatusProbeResult> {
  const { runtime, authFile } = input;
  if (!runtime.installation.available || !runtime.codexCliExecutionPath) {
    return {
      status: createUnavailableRuntimeStatus(runtime, runtime.installation.reason),
      refreshedAuthFile: null,
      authError: null,
    };
  }

  const lastUpdatedAt = Date.now();
  if (!authFile?.tokens?.account_id && !authFile?.OPENAI_API_KEY) {
    return {
      status: createRuntimeStatusSnapshot(runtime, {
        installation: runtime.installation,
        session: buildUnavailableSession('requires_login'),
        liveAccountIdentityKey: null,
        quota: null,
        quotaByLimitId: null,
        authFilePath: runtime.authFilePath,
        stateDbPath: runtime.stateDbPath,
        storagePath: runtime.storagePath,
        authLastUpdatedAt: runtime.authLastUpdatedAt,
        extensionStateUpdatedAt: runtime.extensionStateUpdatedAt,
        lastUpdatedAt,
      }),
      refreshedAuthFile: null,
      authError: null,
    };
  }

  const collectFromCodexHome = async (codexHome: {
    hostPath: string;
    runtimePath: string;
  }): Promise<RuntimeStatusProbeResult> => {
    const authPath = getCodexAuthFilePath(codexHome.hostPath);
    const lastUpdatedAt = Date.now();

    try {
      if (input.writeAuthFile !== false) {
        writeCodexAuthFile(authFile, authPath);
      }

      const client = createCodexClient(runtime, codexHome.runtimePath);
      const snapshot = await client.collectSnapshot({ refreshToken: input.refreshToken ?? false });
      const refreshedAuthFile = getSafeRefreshedAuthFile(authFile, readCodexAuthFile(authPath));
      const { quota: rateLimits, quotaByLimitId } = normalizeRateLimitsSnapshot(
        snapshot,
        authFile.tokens?.account_id,
        lastUpdatedAt,
      );

      const terminalAuthError = snapshot.authError
        ? isTerminalCodexAuthError(new Error(snapshot.authError))
        : false;
      const account = terminalAuthError ? null : (snapshot.account?.account ?? null);
      // account/read only reports a real "logged out" state by fulfilling with a
      // null account (see openai/codex GetAccountResponse) — it never throws for
      // that case. So a non-terminal snapshot.authError here means the read itself
      // failed (timeout, transient network error, app-server hiccup), not that the
      // account was confirmed logged out. Treat that as unavailable/inconclusive
      // instead of requires_login, so a single flaky probe can't force a full
      // relogin and doesn't get stuck (requires_login skips future background
      // refresh attempts for this account).
      const storedEmail = input.getPreferredCodexEmail(authFile, null);
      const identityConflict = Boolean(
        (!refreshedAuthFile && input.writeAuthFile === false) ||
        (account &&
          ((account.email &&
            storedEmail &&
            account.email.trim().toLowerCase() !== storedEmail.trim().toLowerCase()) ||
            (account.type === 'apiKey' && authFile.tokens))),
      );
      const sessionState: CodexSessionSnapshot['state'] = identityConflict
        ? 'unavailable'
        : account
          ? 'ready'
          : terminalAuthError
            ? 'requires_login'
            : snapshot.authError
              ? 'unavailable'
              : 'requires_login';
      const planType = account?.planType ?? rateLimits?.planType ?? snapshot.planTypeHint ?? null;
      const email = authFile.tokens
        ? input.getPreferredCodexEmail(authFile, account?.email)
        : (account?.email ?? null);
      const authMode =
        normalizeCodexAuthMode(snapshot.authMode) ??
        normalizeCodexAuthMode(snapshot.authStatus?.authMethod) ??
        (account?.type === 'chatgpt'
          ? 'chatgpt'
          : account?.type === 'apiKey'
            ? 'apikey'
            : normalizeCodexAuthMode(authFile.auth_mode));

      return {
        status: createRuntimeStatusSnapshot(runtime, {
          installation: runtime.installation,
          session: {
            state: sessionState,
            accountType: account?.type ?? null,
            authMode,
            email,
            planType,
            requiresOpenaiAuth:
              snapshot.account?.requiresOpenaiAuth ??
              snapshot.authStatus?.requiresOpenaiAuth ??
              (terminalAuthError || !account),
            serviceTier: normalizeCodexServiceTier(snapshot.config?.config?.service_tier ?? null),
            agentMode: null,
            lastUpdatedAt,
          },
          liveAccountIdentityKey: identityConflict
            ? null
            : getLiveCodexAccountIdentityKey({
                authFile: refreshedAuthFile ?? authFile,
                planType,
                fallbackEmail: email,
              }),
          quota: identityConflict ? null : rateLimits,
          quotaByLimitId: identityConflict ? null : quotaByLimitId,
          authFilePath: runtime.authFilePath,
          stateDbPath: runtime.stateDbPath,
          storagePath: runtime.storagePath,
          authLastUpdatedAt: runtime.authLastUpdatedAt,
          extensionStateUpdatedAt: runtime.extensionStateUpdatedAt,
          lastUpdatedAt,
        }),
        refreshedAuthFile: identityConflict ? null : refreshedAuthFile,
        authError: identityConflict ? 'CODEX_AUTH_IDENTITY_MISMATCH' : snapshot.authError,
      };
    } catch (error) {
      const refreshedAuthFile = getSafeRefreshedAuthFile(authFile, readCodexAuthFile(authPath));
      const safeAuthFile = refreshedAuthFile ?? authFile;
      const authError = error instanceof Error ? error.message : String(error);

      logger.error(`Failed to collect ${runtime.displayName} Codex status from app-server`, error);
      return {
        status: createRuntimeStatusSnapshot(runtime, {
          installation: runtime.installation,
          session: buildUnavailableSession('unavailable'),
          liveAccountIdentityKey: getLiveCodexAccountIdentityKey({
            authFile: safeAuthFile,
            planType: getCodexPlanTypeHint(safeAuthFile),
            fallbackEmail: safeAuthFile?.tokens
              ? input.getPreferredCodexEmail(safeAuthFile, null)
              : null,
          }),
          quota: null,
          quotaByLimitId: null,
          authFilePath: runtime.authFilePath,
          stateDbPath: runtime.stateDbPath,
          storagePath: runtime.storagePath,
          authLastUpdatedAt: runtime.authLastUpdatedAt,
          extensionStateUpdatedAt: runtime.extensionStateUpdatedAt,
          lastUpdatedAt,
        }),
        refreshedAuthFile,
        authError,
      };
    }
  };

  if (input.codexHomePath) {
    return collectFromCodexHome({
      hostPath: input.codexHomePath,
      runtimePath: input.codexHomePath,
    });
  }

  return withTemporaryCodexHome(runtime, 'quotawing-probe-', collectFromCodexHome);
}
