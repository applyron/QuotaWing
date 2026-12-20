import fsp from 'fs/promises';
import os from 'os';
import path from 'path';
import { randomUUID } from 'crypto';
import { logger } from '../utils/logger';
import { ensureFreshCodexLoginUrl } from './codexLoginUrl';
import { createCodexClient, waitForAuthFile } from './codexAdapter/status';
import { createRuntimeSelection, getActiveRuntimeOrThrow } from './codexAdapter/runtimeEnvironment';
import { persistNewCodexAccountFromAuthFile } from './codexAdapter/accountPool';
import { runWithCodexAuthOperationLock } from './codexAuthOperationLock';
import {
  clearCodexLoginBrowserPartition,
  flushCodexLoginBrowserPartition,
  openCodexLoginBrowserWindow,
  probeCodexLoginBrowserPartitionHealth,
  type CodexLoginBrowserWindowHandle,
} from './codexLoginBrowserWindowService';
import { getCodexIdentityKey } from './codexIdentity';
import {
  createCodexLoginPartitionName,
  getCodexLoginPartition,
  setCodexLoginPartition,
} from './codexLoginPartitionStore';
import { CodexAccountStore } from './codexAccountStore';
import type { CodexAppServerClient } from './codexAppServerClient';
import type { CodexAccountRecord, CodexLoginCompleteResult, CodexLoginStartResult } from './types';
import type { CodexRuntimeEnvironment } from './codexAdapter/types';

type LoginSessionMode = 'browser' | 'device-code';
type LoginPartitionSource = 'new-login' | 'new-repair' | 'existing-account' | 'none';

const BROWSER_LOGIN_COMPLETE_TIMEOUT_MS = 10 * 60 * 1000;
const DEVICE_CODE_LOGIN_COMPLETE_TIMEOUT_MS = 15 * 60 * 1000;
export const LOGIN_TEMP_DIR_PREFIX = 'quotawing-login-';
// Generous relative to BROWSER/DEVICE_CODE timeouts above so an in-progress login
// is never swept; only directories that survived a crashed/killed run qualify.
const STALE_LOGIN_TEMP_DIR_MAX_AGE_MS = 60 * 60 * 1000;

interface StartCodexLoginOptions {
  accountId?: string | null;
}

interface LoginSession {
  id: string;
  mode: LoginSessionMode;
  runtime: CodexRuntimeEnvironment;
  codexHomePath: string;
  loginId: string;
  partition: string | null;
  partitionSource: LoginPartitionSource;
  targetAccount: CodexAccountRecord | null;
  targetIdentityKey: string | null;
  client: CodexAppServerClient;
  browserWindow: CodexLoginBrowserWindowHandle | null;
  browserWindowClosedByService: boolean;
  completionPromise: Promise<void> | null;
  completeRequestPromise: Promise<CodexLoginCompleteResult> | null;
  cancellationPromise: Promise<never>;
  rejectCancellation: (error: Error) => void;
  cleanupPromise: Promise<void> | null;
  expiresAt: number | null;
}

const sessions = new Map<string, LoginSession>();
let acceptingLoginWork = true;
const pendingStarts = new Set<Promise<CodexLoginStartResult>>();

async function trackLoginStart(
  action: () => Promise<CodexLoginStartResult>,
): Promise<CodexLoginStartResult> {
  if (!acceptingLoginWork) throw new Error('CODEX_LOGIN_SERVICE_CLOSED');
  const operation = Promise.resolve().then(action);
  pendingStarts.add(operation);
  try {
    return await operation;
  } finally {
    pendingStarts.delete(operation);
  }
}

function toStartResult(
  session: LoginSession,
  payload:
    | { mode: 'browser'; authUrl: string }
    | { mode: 'device-code'; verificationUrl: string; userCode: string },
): CodexLoginStartResult {
  const base = {
    sessionId: session.id,
    expiresAt: session.expiresAt,
  };

  return payload.mode === 'browser'
    ? {
        ...base,
        mode: 'browser',
        authUrl: payload.authUrl,
      }
    : {
        ...base,
        mode: 'device-code',
        verificationUrl: payload.verificationUrl,
        userCode: payload.userCode,
      };
}

async function createSessionRuntime(): Promise<{
  runtime: CodexRuntimeEnvironment;
  codexHomePath: string;
  client: CodexAppServerClient;
}> {
  const runtime = getActiveRuntimeOrThrow(createRuntimeSelection());
  const codexHomePath = await fsp.mkdtemp(path.join(os.tmpdir(), LOGIN_TEMP_DIR_PREFIX));
  const client = createCodexClient(runtime, codexHomePath);

  return { runtime, codexHomePath, client };
}

/**
 * Removes leftover `quotawing-login-*` temp directories from a previous run
 * that crashed or was killed before its own cleanup could run. Each such
 * directory holds a plaintext Codex auth.json for whatever login was in
 * progress, so they shouldn't linger past the current process lifetime.
 */
export async function sweepStaleCodexLoginTempDirectories(now: number = Date.now()): Promise<void> {
  const tmpDir = os.tmpdir();
  let entries: string[];
  try {
    entries = await fsp.readdir(tmpDir);
  } catch (error) {
    logger.warn('Failed to list temp directory while sweeping stale Codex login sessions', error);
    return;
  }

  await Promise.all(
    entries
      .filter((entry) => entry.startsWith(LOGIN_TEMP_DIR_PREFIX))
      .map(async (entry) => {
        const entryPath = path.join(tmpDir, entry);
        try {
          const stat = await fsp.stat(entryPath);
          if (!stat.isDirectory() || now - stat.mtimeMs < STALE_LOGIN_TEMP_DIR_MAX_AGE_MS) {
            return;
          }
          await fsp.rm(entryPath, { recursive: true, force: true });
        } catch (error) {
          logger.warn(`Failed to sweep stale Codex login temp directory ${entryPath}`, error);
        }
      }),
  );
}

function getIdentityKeyForAccount(account: CodexAccountRecord): string {
  return getCodexIdentityKey({
    accountId: account.accountId,
    workspace: account.workspace,
  });
}

async function resolveLoginSessionTarget(options?: StartCodexLoginOptions): Promise<{
  targetAccount: CodexAccountRecord | null;
  targetIdentityKey: string | null;
}> {
  const targetAccountId = options?.accountId?.trim();
  if (!targetAccountId) {
    return {
      targetAccount: null,
      targetIdentityKey: null,
    };
  }

  const targetAccount = await CodexAccountStore.getAccount(targetAccountId);
  if (!targetAccount) {
    throw new Error('CODEX_ACCOUNT_NOT_FOUND');
  }

  const targetIdentityKey = getIdentityKeyForAccount(targetAccount);
  return {
    targetAccount,
    targetIdentityKey,
  };
}

function resolveBrowserLoginPartition(input: {
  sessionId: string;
  targetIdentityKey: string | null;
}): {
  partition: string;
  partitionSource: LoginPartitionSource;
} {
  if (!input.targetIdentityKey) {
    return {
      partition: createCodexLoginPartitionName(`login-${input.sessionId}`),
      partitionSource: 'new-login',
    };
  }

  const targetIdentityKey = input.targetIdentityKey;
  const existingPartition = getCodexLoginPartition(targetIdentityKey);
  if (existingPartition) {
    return {
      partition: existingPartition,
      partitionSource: 'existing-account',
    };
  }

  return {
    partition: createCodexLoginPartitionName(`repair-${targetIdentityKey}`),
    partitionSource: 'new-repair',
  };
}

function createCancellationController(): {
  promise: Promise<never>;
  reject: (error: Error) => void;
} {
  let rejectCancellation!: (error: Error) => void;
  const promise = new Promise<never>((_resolve, reject) => {
    rejectCancellation = reject;
  });
  promise.catch(() => undefined);
  return { promise, reject: rejectCancellation };
}

function getPartitionSourceForCompletedBrowserLogin(
  partitionSource: LoginPartitionSource,
): 'login' | 'repair' {
  return partitionSource === 'new-repair' || partitionSource === 'existing-account'
    ? 'repair'
    : 'login';
}

async function cleanupSession(session: LoginSession): Promise<void> {
  if (session.cleanupPromise) {
    return session.cleanupPromise;
  }

  session.cleanupPromise = (async () => {
    session.browserWindowClosedByService = true;
    session.browserWindow?.close();
    session.browserWindow = null;
    await session.client.dispose({ requireExit: true });
    await fsp.rm(session.codexHomePath, { recursive: true, force: true });
    sessions.delete(session.id);
  })();
  try {
    await session.cleanupPromise;
  } catch (error) {
    session.cleanupPromise = null;
    throw error;
  }
}

async function clearOwnedTransientPartition(session: LoginSession): Promise<void> {
  if (
    !session.partition ||
    (session.partitionSource !== 'new-login' && session.partitionSource !== 'new-repair')
  ) {
    return;
  }

  const partition = session.partition;
  await clearCodexLoginBrowserPartition(partition);
  session.partition = null;
  session.partitionSource = 'none';
}

async function cancelSession(session: LoginSession, error: Error): Promise<void> {
  session.rejectCancellation(error);
  if (session.loginId) {
    await session.client.cancelChatGptLogin(session.loginId).catch(() => undefined);
  }
  await clearOwnedTransientPartition(session);
  await cleanupSession(session);
}

function armLoginCompletion(session: LoginSession): void {
  session.expiresAt = null;
  session.completeRequestPromise = null;
  session.completionPromise = session.client.waitForChatGptLoginCompletion(session.loginId);
  session.completionPromise.catch(() => undefined);
}

async function startDeviceCodeSession(session: LoginSession): Promise<CodexLoginStartResult> {
  session.browserWindowClosedByService = true;
  session.browserWindow?.close();
  session.browserWindow = null;
  await clearOwnedTransientPartition(session);
  session.partition = null;
  session.partitionSource = 'none';
  if (!acceptingLoginWork) throw new Error('CODEX_LOGIN_SERVICE_CLOSED');
  const result = await session.client.startChatGptDeviceCodeLogin();
  if (!acceptingLoginWork) throw new Error('CODEX_LOGIN_SERVICE_CLOSED');
  session.mode = 'device-code';
  session.loginId = result.loginId;
  armLoginCompletion(session);
  return toStartResult(session, {
    mode: 'device-code',
    verificationUrl: result.verificationUrl,
    userCode: result.userCode,
  });
}

async function persistCompletedSession(session: LoginSession): Promise<CodexAccountRecord> {
  const authFile = await waitForAuthFile(session.codexHomePath, 10_000);
  if (!authFile?.tokens?.account_id) {
    throw new Error('CODEX_AUTH_FILE_NOT_FOUND');
  }

  const account = await persistNewCodexAccountFromAuthFile({
    runtime: session.runtime,
    authFile,
    expectedAccount: session.targetAccount,
  });
  const identityKey = getCodexIdentityKey({
    accountId: account.accountId,
    workspace: account.workspace,
  });
  if (session.targetIdentityKey && session.targetIdentityKey !== identityKey) {
    throw new Error('CODEX_RELOGIN_IDENTITY_MISMATCH');
  }

  if (session.mode === 'browser') {
    if (!session.partition) {
      throw new Error('CODEX_LOGIN_PARTITION_MISSING');
    }

    await flushCodexLoginBrowserPartition(session.partition);
    const partitionProbe = await probeCodexLoginBrowserPartitionHealth(session.partition);
    const previousPartition = setCodexLoginPartition({
      identityKey,
      partition: session.partition,
      source: getPartitionSourceForCompletedBrowserLogin(session.partitionSource),
      health: partitionProbe.health,
      lastUsedAt: partitionProbe.checkedAt,
      lastFlushAt: partitionProbe.checkedAt,
    });
    if (previousPartition) {
      await clearCodexLoginBrowserPartition(previousPartition);
    }
  }

  return account;
}

function getCompleteRequestTimeoutMs(session: LoginSession): number {
  return session.mode === 'device-code'
    ? DEVICE_CODE_LOGIN_COMPLETE_TIMEOUT_MS
    : BROWSER_LOGIN_COMPLETE_TIMEOUT_MS;
}

function isCodexLoginTimeout(error: unknown): boolean {
  return error instanceof Error && error.message === 'CODEX_LOGIN_TIMEOUT';
}

async function waitForCompleteRequest(session: LoginSession): Promise<void> {
  if (!session.completionPromise) {
    throw new Error('CODEX_LOGIN_SESSION_NOT_READY');
  }

  const completion = Promise.race([session.completionPromise, session.cancellationPromise]);
  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(
      () => reject(new Error('CODEX_LOGIN_TIMEOUT')),
      getCompleteRequestTimeoutMs(session),
    );

    completion.then(
      () => {
        clearTimeout(timeout);
        resolve();
      },
      (error) => {
        clearTimeout(timeout);
        reject(error);
      },
    );
  });
}

async function completeSession(session: LoginSession): Promise<CodexLoginCompleteResult> {
  if (!session.completionPromise) {
    throw new Error('CODEX_LOGIN_SESSION_NOT_READY');
  }

  try {
    await waitForCompleteRequest(session);
    session.browserWindowClosedByService = true;
    session.browserWindow?.close();
    session.browserWindow = null;
    const account = await runWithCodexAuthOperationLock(() => persistCompletedSession(session));
    await cleanupSession(session);
    return { status: 'completed', accounts: [account] };
  } catch (error) {
    if (isCodexLoginTimeout(error)) {
      throw error;
    }
    await clearOwnedTransientPartition(session);
    await cleanupSession(session);
    throw error;
  }
}

function attachBrowserWindowToSession(session: LoginSession, url: string): void {
  if (!session.partition) {
    throw new Error('CODEX_LOGIN_PARTITION_MISSING');
  }

  const browserWindow = openCodexLoginBrowserWindow({
    url,
    partition: session.partition,
  });
  session.browserWindow = browserWindow;
  browserWindow.closed.then(() => {
    if (session.browserWindowClosedByService || sessions.get(session.id) !== session) {
      return;
    }

    void cancelSession(session, new Error('CODEX_LOGIN_CANCELLED')).catch(() => {
      logger.warn('Codex login session cleanup failed.');
    });
  });
}

export class CodexLoginSessionService {
  static start(options?: StartCodexLoginOptions): Promise<CodexLoginStartResult> {
    return trackLoginStart(() => this.startBrowserInternal(options));
  }

  private static async startBrowserInternal(
    options?: StartCodexLoginOptions,
  ): Promise<CodexLoginStartResult> {
    const sessionId = randomUUID();
    const target = await resolveLoginSessionTarget(options);
    const partition = resolveBrowserLoginPartition({
      sessionId,
      targetIdentityKey: target.targetIdentityKey,
    });
    const { runtime, codexHomePath, client } = await createSessionRuntime();
    const cancellation = createCancellationController();
    const session: LoginSession = {
      id: sessionId,
      mode: 'browser',
      runtime,
      codexHomePath,
      loginId: '',
      partition: partition.partition,
      partitionSource: partition.partitionSource,
      targetAccount: target.targetAccount,
      targetIdentityKey: target.targetIdentityKey,
      client,
      browserWindow: null,
      browserWindowClosedByService: false,
      completionPromise: null,
      completeRequestPromise: null,
      cancellationPromise: cancellation.promise,
      rejectCancellation: cancellation.reject,
      cleanupPromise: null,
      expiresAt: null,
    };

    sessions.set(session.id, session);
    try {
      if (!acceptingLoginWork) throw new Error('CODEX_LOGIN_SERVICE_CLOSED');
      const result = await client.startChatGptLogin();
      if (!acceptingLoginWork) throw new Error('CODEX_LOGIN_SERVICE_CLOSED');
      session.loginId = result.loginId;
      armLoginCompletion(session);
      const authUrl = ensureFreshCodexLoginUrl(result.authUrl, {
        loginHintEmail: session.targetAccount?.email ?? null,
      });
      try {
        attachBrowserWindowToSession(session, authUrl);
      } catch {
        await client.cancelChatGptLogin(session.loginId).catch(() => undefined);
        return await startDeviceCodeSession(session);
      }
      return toStartResult(session, { mode: 'browser', authUrl });
    } catch (error) {
      if (!acceptingLoginWork) {
        await cleanupSession(session);
        throw new Error('CODEX_LOGIN_SERVICE_CLOSED', { cause: error });
      }
      try {
        sessions.set(session.id, session);
        return await startDeviceCodeSession(session);
      } catch (fallbackError) {
        await cleanupSession(session);
        throw fallbackError instanceof Error ? fallbackError : error;
      }
    }
  }

  static startDeviceCode(options?: StartCodexLoginOptions): Promise<CodexLoginStartResult> {
    return trackLoginStart(() => this.startDeviceCodeInternal(options));
  }

  private static async startDeviceCodeInternal(
    options?: StartCodexLoginOptions,
  ): Promise<CodexLoginStartResult> {
    const sessionId = randomUUID();
    const target = await resolveLoginSessionTarget(options);
    const { runtime, codexHomePath, client } = await createSessionRuntime();
    const cancellation = createCancellationController();
    const session: LoginSession = {
      id: sessionId,
      mode: 'device-code',
      runtime,
      codexHomePath,
      loginId: '',
      partition: null,
      partitionSource: 'none',
      targetAccount: target.targetAccount,
      targetIdentityKey: target.targetIdentityKey,
      client,
      browserWindow: null,
      browserWindowClosedByService: false,
      completionPromise: null,
      completeRequestPromise: null,
      cancellationPromise: cancellation.promise,
      rejectCancellation: cancellation.reject,
      cleanupPromise: null,
      expiresAt: null,
    };

    try {
      sessions.set(session.id, session);
      return await startDeviceCodeSession(session);
    } catch (error) {
      await cleanupSession(session);
      throw error;
    }
  }

  static async complete(sessionId: string): Promise<CodexLoginCompleteResult> {
    if (!acceptingLoginWork) throw new Error('CODEX_LOGIN_SERVICE_CLOSED');
    const session = sessions.get(sessionId);
    if (!session) {
      throw new Error('CODEX_LOGIN_SESSION_NOT_FOUND');
    }

    if (session.completeRequestPromise) {
      return session.completeRequestPromise;
    }

    const requestPromise = completeSession(session);
    session.completeRequestPromise = requestPromise;
    try {
      return await requestPromise;
    } finally {
      if (
        sessions.get(session.id) === session &&
        session.completeRequestPromise === requestPromise
      ) {
        session.completeRequestPromise = null;
      }
    }
  }

  static async cancel(sessionId: string): Promise<void> {
    const session = sessions.get(sessionId);
    if (!session) {
      return;
    }

    await cancelSession(session, new Error('CODEX_LOGIN_CANCELLED'));
  }

  static async shutdown(): Promise<void> {
    acceptingLoginWork = false;
    const closeSessions = async () => {
      const results = await Promise.allSettled(
        [...sessions.values()].map(async (session) => {
          session.rejectCancellation(new Error('CODEX_LOGIN_SERVICE_CLOSED'));
          // Completion may already be persisting under the auth lock; let it finish.
          await session.completeRequestPromise?.catch(() => undefined);
          if (sessions.get(session.id) === session) {
            await cancelSession(session, new Error('CODEX_LOGIN_SERVICE_CLOSED'));
          }
        }),
      );
      if (results.some((result) => result.status === 'rejected')) {
        throw new Error('CODEX_LOGIN_CLEANUP_FAILED');
      }
    };
    const closing = closeSessions();
    const results = await Promise.allSettled([closing, ...pendingStarts]);
    await closeSessions();
    if (results[0]?.status === 'rejected') throw new Error('CODEX_LOGIN_CLEANUP_FAILED');
  }
}
