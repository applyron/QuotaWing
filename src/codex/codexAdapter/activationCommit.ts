import fs from 'fs';
import { randomUUID } from 'crypto';
import { logger } from '../../utils/logger';
import { readCodexAuthFile } from '../codexAuth';
import { decideCodexGlobalAuthFreshness } from '../codexAuthFreshness';
import { getCodexIdentityKey } from '../codexIdentity';
import {
  recordCodexAuthOperation,
  type CodexAuthOperationType,
} from '../codexAuthOperationJournal';
import {
  commitCodexGlobalAuthFile,
  rollbackCodexGlobalAuthCommit,
  type CodexGlobalAuthCommitResult,
} from '../codexGlobalAuthCommit';
import type { CodexAccountRecord, CodexAuthFile } from '../types';
import type { CodexAuthJournalContext } from '../codexAccountStore';

export function readCodexAuthFileMtimeMs(authFilePath: string): number | null {
  try {
    return fs.statSync(authFilePath).mtimeMs;
  } catch {
    return null;
  }
}

export async function commitCodexActivationAuth(input: {
  authFilePath: string;
  targetAuthFile: CodexAuthFile;
  expectedBeforeAuthFile: CodexAuthFile | null;
  commit: (journal: Partial<CodexAuthJournalContext>) => Promise<void>;
  rollbackReason: string;
  operationType?: CodexAuthOperationType;
  account?: CodexAccountRecord | null;
  areAuthFilesEquivalent(left: CodexAuthFile | null, right: CodexAuthFile | null): boolean;
  isAuthFileForAccount(account: CodexAccountRecord, authFile: CodexAuthFile | null): boolean;
}): Promise<CodexGlobalAuthCommitResult> {
  const operationId = randomUUID();
  const startedAt = Date.now();
  const previousAuthFile = readCodexAuthFile(input.authFilePath);
  const previousAuthMtimeMs = readCodexAuthFileMtimeMs(input.authFilePath);
  const identityKey = input.account
    ? getCodexIdentityKey({
        accountId: input.account.accountId,
        workspace: input.account.workspace,
      })
    : null;
  let globalCommit: CodexGlobalAuthCommitResult | null = null;
  let rollbackResult: string | null = 'not_attempted';

  try {
    globalCommit = commitCodexGlobalAuthFile({
      authFilePath: input.authFilePath,
      targetAuthFile: input.targetAuthFile,
      expectedBeforeAuthFile: input.expectedBeforeAuthFile,
      validateStagedAuthFile: (stagedAuthFile) => {
        if (!input.areAuthFilesEquivalent(stagedAuthFile, input.targetAuthFile)) {
          throw new Error('CODEX_GLOBAL_AUTH_WRITE_VERIFY_FAILED');
        }
        if (
          input.account &&
          stagedAuthFile.tokens?.account_id &&
          !input.isAuthFileForAccount(input.account, stagedAuthFile)
        ) {
          throw new Error('CODEX_GLOBAL_AUTH_IDENTITY_MISMATCH');
        }

        const freshnessDecision = decideCodexGlobalAuthFreshness({
          globalAuthFile: previousAuthFile,
          targetAuthFile: stagedAuthFile,
          globalMtimeMs: previousAuthMtimeMs,
          targetLastRefreshedAt: input.account?.lastRefreshedAt,
        });
        if (freshnessDecision === 'keep_global') {
          throw new Error('CODEX_GLOBAL_AUTH_STALE_TARGET');
        }
        if (freshnessDecision === 'target_unusable') {
          throw new Error('CODEX_GLOBAL_AUTH_TARGET_UNUSABLE');
        }
      },
    });

    await input.commit({
      operationId,
      operationType: input.operationType ?? 'activate',
      rollbackAvailable: globalCommit.rollbackAvailable,
      reason: input.rollbackReason,
    });
    recordCodexAuthOperation({
      operationId,
      operationType: input.operationType ?? 'activate',
      outcome: 'success',
      accountId: input.account?.accountId ?? input.targetAuthFile.tokens?.account_id ?? null,
      identityKey,
      beforeAuthFile: globalCommit.previousAuthFile,
      afterAuthFile: globalCommit.committedAuthFile,
      authMtimeMs: globalCommit.committedAuthMtimeMs,
      startedAt,
      rollbackAvailable: globalCommit.rollbackAvailable,
      rollbackResult: 'not_needed',
      reason: input.rollbackReason,
    });
    return globalCommit;
  } catch (error) {
    if (globalCommit) {
      const rollback = rollbackCodexGlobalAuthCommit(globalCommit);
      rollbackResult = rollback.status;
      if (rollback.status === 'failed') {
        logger.warn('Failed to roll back Codex global auth after activation commit failure', {
          reason: input.rollbackReason,
          error: rollback.errorMessage,
        });
      } else if (rollback.status === 'skipped_external_change') {
        logger.warn(
          `Skipping Codex global auth rollback because auth.json changed externally (${input.rollbackReason}).`,
        );
      }
    } else if (
      error &&
      typeof error === 'object' &&
      typeof (error as { rollbackResult?: unknown }).rollbackResult === 'string'
    ) {
      rollbackResult = (error as { rollbackResult: string }).rollbackResult;
    }

    recordCodexAuthOperation({
      operationId,
      operationType: input.operationType ?? 'activate',
      outcome: 'failure',
      accountId: input.account?.accountId ?? input.targetAuthFile.tokens?.account_id ?? null,
      identityKey,
      beforeAuthFile: previousAuthFile,
      afterAuthFile: readCodexAuthFile(input.authFilePath),
      authMtimeMs: readCodexAuthFileMtimeMs(input.authFilePath),
      startedAt,
      rollbackAvailable: true,
      rollbackResult,
      reason: input.rollbackReason,
      errorMessage: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
}
