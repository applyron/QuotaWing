import { logger } from '../utils/logger';
import { ensureFreshCodexLoginUrl } from './codexLoginUrl';
import {
  clearCodexLoginBrowserPartition,
  openCodexLoginBrowserWindow,
  type CodexLoginBrowserWindowHandle,
} from './codexLoginBrowserWindowService';
import { getCodexIdentityKey } from './codexIdentity';
import {
  getCodexLoginPartition,
  markCodexLoginPartitionHealth,
  markCodexLoginPartitionRecovered,
} from './codexLoginPartitionStore';
import { getLiveCodexAccountIdentityKey } from './codexAdapter/accountIdentity';
import { createCodexClient, waitForAuthFile, withTemporaryCodexHome } from './codexAdapter/status';
import type { CodexRuntimeEnvironment } from './codexAdapter/types';
import type { CodexAppServerClient, CodexAppServerSnapshot } from './codexAppServerClient';
import type { CodexAccountRecord, CodexAuthFile } from './types';

const DEFAULT_PARTITION_RECOVERY_TIMEOUT_MS = 15_000;
const PARTITION_RECOVERY_SNAPSHOT_TIMEOUT_MS = 5_000;

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T | null> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => resolve(null), timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timeout);
        resolve(value);
      },
      (error) => {
        clearTimeout(timeout);
        reject(error);
      },
    );
  });
}

function waitForWindowClosed(handle: CodexLoginBrowserWindowHandle): Promise<null> {
  return handle.closed.then(() => null);
}

function getSnapshotPlanType(snapshot: CodexAppServerSnapshot): string | null {
  return (
    snapshot.account?.account?.planType ??
    snapshot.rateLimits?.rateLimits?.planType ??
    snapshot.latestRateLimitsNotification?.rateLimits?.planType ??
    snapshot.planTypeHint ??
    null
  );
}

function getSnapshotEmail(snapshot: CodexAppServerSnapshot): string | null {
  return snapshot.account?.account?.email ?? null;
}

function hasWorkspaceIdentity(identityKey: string | null): boolean {
  return Boolean(identityKey?.includes('::'));
}

function getAccountIdentityKey(account: CodexAccountRecord): string {
  return getCodexIdentityKey({
    accountId: account.accountId,
    workspace: account.workspace,
  });
}

async function verifyRecoveredPartitionIdentity(input: {
  account: CodexAccountRecord;
  authFile: CodexAuthFile | null;
  client: CodexAppServerClient;
}): Promise<{ accepted: boolean; cleanupPartition: boolean }> {
  if (!input.authFile?.tokens?.account_id) {
    return { accepted: false, cleanupPartition: false };
  }

  if (input.authFile.tokens.account_id !== input.account.accountId) {
    return { accepted: false, cleanupPartition: true };
  }

  const snapshot = await withTimeout(
    input.client.collectSnapshot({
      refreshToken: false,
      timeoutMs: PARTITION_RECOVERY_SNAPSHOT_TIMEOUT_MS,
    }),
    PARTITION_RECOVERY_SNAPSHOT_TIMEOUT_MS,
  );
  if (!snapshot?.account?.account) {
    return { accepted: false, cleanupPartition: false };
  }

  const expectedIdentityKey = getAccountIdentityKey(input.account);
  const recoveredIdentityKey = getLiveCodexAccountIdentityKey({
    authFile: input.authFile,
    planType: getSnapshotPlanType(snapshot),
    fallbackEmail: getSnapshotEmail(snapshot) ?? input.account.email,
  });

  if (recoveredIdentityKey === expectedIdentityKey) {
    return { accepted: true, cleanupPartition: false };
  }

  if (!recoveredIdentityKey) {
    return { accepted: false, cleanupPartition: false };
  }

  if (input.account.workspace && !hasWorkspaceIdentity(recoveredIdentityKey)) {
    return { accepted: false, cleanupPartition: false };
  }

  return { accepted: false, cleanupPartition: true };
}

async function clearRejectedPartitionRecovery(input: {
  account: CodexAccountRecord;
  identityKey: string;
  partition: string;
}): Promise<void> {
  try {
    markCodexLoginPartitionHealth({
      identityKey: input.identityKey,
      partition: input.partition,
      source: 'recovered',
      health: 'mismatched',
      lastUsedAt: Date.now(),
    });
    await clearCodexLoginBrowserPartition(input.partition);
  } catch (error) {
    logger.warn('Failed to clear a rejected Codex partition recovery mapping.', error);
  }
}

export async function tryRecoverCodexAuthFromLoginPartition(input: {
  account: CodexAccountRecord;
  runtime: CodexRuntimeEnvironment;
  timeoutMs?: number;
}): Promise<CodexAuthFile | null> {
  const identityKey = getAccountIdentityKey(input.account);
  const partition = getCodexLoginPartition(identityKey);
  if (!partition) {
    return null;
  }

  return withTemporaryCodexHome(input.runtime, 'quotawing-partition-recovery-', async (home) => {
    const client = createCodexClient(input.runtime, home.runtimePath);
    let loginWindow: CodexLoginBrowserWindowHandle | null = null;
    let loginId: string | null = null;
    let completed = false;

    try {
      const login = await client.startChatGptLogin();
      loginId = login.loginId;
      const completionPromise = client.waitForChatGptLoginCompletion(login.loginId);
      loginWindow = openCodexLoginBrowserWindow({
        url: ensureFreshCodexLoginUrl(login.authUrl, {
          loginHintEmail: input.account.email,
        }),
        partition,
        show: false,
      });

      const completion = await withTimeout(
        Promise.race([completionPromise, waitForWindowClosed(loginWindow)]),
        input.timeoutMs ?? DEFAULT_PARTITION_RECOVERY_TIMEOUT_MS,
      );
      if (completion !== undefined) {
        return null;
      }

      completed = true;
      loginWindow.close();
      const authFile = await waitForAuthFile(home.hostPath, 10_000);
      const verification = await verifyRecoveredPartitionIdentity({
        account: input.account,
        authFile,
        client,
      });
      if (!verification.accepted) {
        if (verification.cleanupPartition) {
          await clearRejectedPartitionRecovery({
            account: input.account,
            identityKey,
            partition,
          });
        }
        return null;
      }

      markCodexLoginPartitionRecovered({
        identityKey,
        partition,
      });
      return authFile;
    } catch (error) {
      logger.warn('Codex partition recovery failed for an account.', error);
      return null;
    } finally {
      if (!completed && loginId) {
        await client.cancelChatGptLogin(loginId).catch(() => undefined);
      }
      loginWindow?.close();
      await client.dispose().catch(() => undefined);
    }
  });
}
