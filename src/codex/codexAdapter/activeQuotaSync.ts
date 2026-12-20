import { logger } from '../../utils/logger';
import { CodexAccountStore } from '../codexAccountStore';
import { readCodexAuthFile } from '../codexAuth';
import { isTerminalCodexAuthError } from '../codexAuthErrors';
import { getCodexIdentityKey } from '../codexIdentity';
import { getLiveCodexAccountIdentityKey } from './accountIdentity';
import { createReloginRequiredSnapshot } from './accountPool';
import { createCodexClient } from './status';
import type { CodexAccountRecord, CodexAuthFile } from '../types';
import { normalizeRateLimitsSnapshot } from './quotaSnapshot';
import type { CodexRuntimeEnvironment } from './types';

let sharedReader: ((account: CodexAccountRecord) => Promise<boolean>) | undefined;
export function setSharedQuotaReader(reader: typeof sharedReader) {
  sharedReader = reader;
}
const ACTIVE_QUOTA_ONLY_SYNC_THROTTLE_MS = 10_000;

interface ActiveQuotaOnlySyncResult {
  account: CodexAccountRecord | null;
  didAttempt: boolean;
  didUpdate: boolean;
}

let activeQuotaOnlySyncInFlight: {
  identityKey: string;
  promise: Promise<ActiveQuotaOnlySyncResult>;
} | null = null;
let lastActiveQuotaOnlySync: {
  identityKey: string;
  completedAt: number;
  result: ActiveQuotaOnlySyncResult;
  failures: number;
} | null = null;

function getAccountIdentityKey(account: CodexAccountRecord): string {
  return getCodexIdentityKey({
    accountId: account.accountId,
    workspace: account.workspace,
  });
}

function isGlobalAuthForActiveAccount(input: {
  account: CodexAccountRecord;
  authFile: CodexAuthFile | null;
}): boolean {
  const liveIdentityKey = getLiveCodexAccountIdentityKey({
    authFile: input.authFile,
    planType: input.account.snapshot?.session.planType ?? null,
    fallbackEmail: input.account.email,
  });

  return liveIdentityKey === getAccountIdentityKey(input.account);
}

async function performActiveQuotaOnlySync(input: {
  runtime: CodexRuntimeEnvironment;
  account: CodexAccountRecord;
  authFile: CodexAuthFile;
}): Promise<ActiveQuotaOnlySyncResult> {
  try {
    const client = createCodexClient(input.runtime, input.runtime.storagePath!);
    const measuredAt = Date.now();
    const rawSnapshot = await client.collectRateLimitsOnly({
      timeoutMs: 5000,
      notificationWaitMs: 150,
    });
    const normalized = normalizeRateLimitsSnapshot(
      rawSnapshot,
      input.account.accountId,
      measuredAt,
    );

    if (!normalized.quota) {
      if (rawSnapshot.authError) {
        const authError = new Error(rawSnapshot.authError);
        logger.warn(
          'Codex active quota-only sync failed; keeping the previous quota snapshot.',
          authError,
        );
        if (isTerminalCodexAuthError(authError)) {
          const snapshot = createReloginRequiredSnapshot(input.account);
          await CodexAccountStore.updateSnapshot(input.account.id, snapshot);
          return {
            account: {
              ...input.account,
              snapshot,
              updatedAt: Date.now(),
              lastRefreshedAt: snapshot.lastUpdatedAt,
            },
            didAttempt: true,
            didUpdate: true,
          };
        }
      }
      return {
        account: input.account,
        didAttempt: true,
        didUpdate: false,
      };
    }

    const updatedAccount = await CodexAccountStore.updateQuotaSnapshot({
      id: input.account.id,
      expectedIdentityKey: getAccountIdentityKey(input.account),
      quota: normalized.quota,
      quotaByLimitId: normalized.quotaByLimitId,
      lastUpdatedAt: measuredAt,
    });

    if (!updatedAccount) {
      return {
        account: input.account,
        didAttempt: true,
        didUpdate: false,
      };
    }

    return {
      account: updatedAccount,
      didAttempt: true,
      didUpdate: true,
    };
  } catch (error) {
    logger.warn('Codex active quota-only sync failed; keeping the previous quota snapshot.', error);
    return {
      account: input.account,
      didAttempt: true,
      didUpdate: false,
    };
  }
}

export async function syncActiveCodexAccountQuotaOnly(input: {
  runtime: CodexRuntimeEnvironment;
  account?: CodexAccountRecord | null;
  authFile?: CodexAuthFile | null;
}): Promise<ActiveQuotaOnlySyncResult> {
  const activeAccount =
    input.account ??
    (await CodexAccountStore.getActiveAccount().catch((error) => {
      logger.warn('Failed to read active Codex account for quota-only sync', error);
      return null;
    }));

  if (!activeAccount) {
    return {
      account: null,
      didAttempt: false,
      didUpdate: false,
    };
  }

  if (activeAccount.snapshot?.session.state === 'requires_login') {
    return {
      account: activeAccount,
      didAttempt: false,
      didUpdate: false,
    };
  }

  if (!input.runtime.installation.available || !input.runtime.storagePath) {
    return {
      account: activeAccount,
      didAttempt: false,
      didUpdate: false,
    };
  }

  const authFile =
    input.authFile !== undefined
      ? input.authFile
      : input.runtime.authFilePath
        ? readCodexAuthFile(input.runtime.authFilePath)
        : null;

  if (!authFile?.tokens?.account_id && !authFile?.OPENAI_API_KEY) {
    return {
      account: activeAccount,
      didAttempt: false,
      didUpdate: false,
    };
  }

  if (!isGlobalAuthForActiveAccount({ account: activeAccount, authFile })) {
    logger.info(
      `Skipping Codex active quota-only sync because global auth does not match active account ${activeAccount.id}.`,
    );
    return {
      account: activeAccount,
      didAttempt: false,
      didUpdate: false,
    };
  }

  if (sharedReader && (await sharedReader(activeAccount))) {
    const updated = await CodexAccountStore.getActiveAccount();
    if (
      updated?.id === activeAccount.id &&
      updated.snapshot?.quota &&
      Date.now() - updated.snapshot.lastUpdatedAt < 90000
    )
      return { account: updated, didAttempt: false, didUpdate: false };
  }
  const identityKey = getAccountIdentityKey(activeAccount);
  const now = Date.now();
  if (
    lastActiveQuotaOnlySync?.identityKey === identityKey &&
    now - lastActiveQuotaOnlySync.completedAt <
      Math.min(300000, ACTIVE_QUOTA_ONLY_SYNC_THROTTLE_MS * 2 ** lastActiveQuotaOnlySync.failures)
  ) {
    return {
      account:
        (activeAccount.snapshot?.lastUpdatedAt ?? 0) >
        (lastActiveQuotaOnlySync.result.account?.snapshot?.lastUpdatedAt ?? 0)
          ? activeAccount
          : lastActiveQuotaOnlySync.result.account,
      didAttempt: false,
      didUpdate: false,
    };
  }

  if (activeQuotaOnlySyncInFlight?.identityKey === identityKey) {
    return activeQuotaOnlySyncInFlight.promise;
  }

  const promise = performActiveQuotaOnlySync({
    runtime: input.runtime,
    account: activeAccount,
    authFile,
  });
  activeQuotaOnlySyncInFlight = {
    identityKey,
    promise,
  };

  try {
    const result = await promise;
    lastActiveQuotaOnlySync = {
      identityKey,
      completedAt: Date.now(),
      failures: result.didUpdate
        ? 0
        : Math.min(
            5,
            1 +
              (lastActiveQuotaOnlySync?.identityKey === identityKey
                ? lastActiveQuotaOnlySync.failures
                : 0),
          ),
      result,
    };
    return result;
  } finally {
    if (activeQuotaOnlySyncInFlight?.promise === promise) {
      activeQuotaOnlySyncInFlight = null;
    }
  }
}

export function resetActiveQuotaOnlySyncStateForTests(): void {
  activeQuotaOnlySyncInFlight = null;
  lastActiveQuotaOnlySync = null;
}
