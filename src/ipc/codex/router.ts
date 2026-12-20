import { ORPCError, os } from '@orpc/server';
import { z } from 'zod';
import { getCodexAccountDisplayIdentity, getCodexWorkspaceLabel } from '../../codex/codexIdentity';
import { CodexService } from '../../codex/service';
import {
  CodexAccountActivationResultSchema,
  CodexActivationRequestSchema,
  CodexActivationStatusSchema,
  CodexLoginCompleteResultSchema,
  CodexLoginStartResultSchema,
  CodexAccountRecordSchema,
  CodexAccountPrioritySchema,
  CodexSwitchRecoveryResultSchema,
  CodexCurrentStatusSchema,
} from '../../codex/schemas';
import { isCodexStorageUnavailableError } from '../../codex/codexStore/storage';
import { ActivityLogService } from '../../services/ActivityLogService';

function buildCodexActivityTarget(account: {
  accountId: string;
  email: string | null;
  label: string | null;
  workspace?: { title: string | null; id: string } | null;
}) {
  const identity = getCodexAccountDisplayIdentity(account);
  const workspaceLabel = getCodexWorkspaceLabel(account.workspace ?? null);

  if (workspaceLabel && account.email) {
    return `${account.email} (${workspaceLabel})`;
  }

  return identity;
}

function toCodexRpcError(error: unknown): ORPCError<string, { reason: string }> {
  if (error instanceof ORPCError) {
    return error;
  }

  if (error instanceof Error) {
    if (
      error.message.startsWith('CODEX_') ||
      error.message === 'ACTIVE_CODEX_ACCOUNT_DELETE_BLOCKED'
    ) {
      return new ORPCError(error.message, {
        status: 500,
        message: error.message,
        data: { reason: error.message },
      });
    }

    if (isCodexStorageUnavailableError(error)) {
      return new ORPCError('CODEX_ACCOUNT_STORE_UNAVAILABLE', {
        status: 500,
        message: 'CODEX_ACCOUNT_STORE_UNAVAILABLE',
        data: { reason: 'CODEX_ACCOUNT_STORE_UNAVAILABLE' },
      });
    }
  }

  return new ORPCError('INTERNAL_SERVER_ERROR', {
    status: 500,
    message: 'Internal server error',
    data: { reason: 'INTERNAL_SERVER_ERROR' },
    cause: error instanceof Error ? error : undefined,
  });
}

export const codexRouter = os.router({
  getCurrentStatus: os
    .input(
      z
        .object({
          refresh: z.boolean().optional(),
        })
        .nullish(),
    )
    .output(CodexCurrentStatusSchema)
    .handler(({ input }) => CodexService.getCurrentStatus({ refresh: input?.refresh })),

  refreshCurrentStatus: os
    .output(CodexCurrentStatusSchema)
    .handler(() => CodexService.refreshCurrentStatus()),

  getCodexActivationStatus: os
    .input(CodexActivationRequestSchema)
    .output(CodexActivationStatusSchema)
    .handler(async ({ input }) => {
      try {
        return await CodexService.getCodexActivationStatus(input);
      } catch (error) {
        throw toCodexRpcError(error);
      }
    }),

  listCodexAccounts: os.output(z.array(CodexAccountRecordSchema)).handler(async () => {
    try {
      return await CodexService.listCodexAccounts();
    } catch (error) {
      throw toCodexRpcError(error);
    }
  }),

  startCodexLogin: os
    .input(
      z
        .object({
          accountId: z.string().min(1).nullable().optional(),
        })
        .nullish(),
    )
    .output(CodexLoginStartResultSchema)
    .handler(async ({ input }) => {
      try {
        return await CodexService.startCodexLogin({
          accountId: input?.accountId ?? null,
        });
      } catch (error) {
        ActivityLogService.record({
          category: 'codex',
          action: 'login-start',
          target: input?.accountId ?? 'codex',
          outcome: 'failure',
          message: error instanceof Error ? error.message : 'Codex login start failed.',
        });
        throw toCodexRpcError(error);
      }
    }),

  startCodexDeviceCodeLogin: os
    .input(
      z
        .object({
          accountId: z.string().min(1).nullable().optional(),
        })
        .nullish(),
    )
    .output(CodexLoginStartResultSchema)
    .handler(async ({ input }) => {
      try {
        return await CodexService.startCodexDeviceCodeLogin({
          accountId: input?.accountId ?? null,
        });
      } catch (error) {
        ActivityLogService.record({
          category: 'codex',
          action: 'login-device-code-start',
          target: input?.accountId ?? 'codex',
          outcome: 'failure',
          message: error instanceof Error ? error.message : 'Codex device-code login start failed.',
        });
        throw toCodexRpcError(error);
      }
    }),

  completeCodexLogin: os
    .input(
      z.object({
        sessionId: z.string().min(1),
      }),
    )
    .output(CodexLoginCompleteResultSchema)
    .handler(async ({ input }) => {
      try {
        const result = await CodexService.completeCodexLogin(input.sessionId);
        for (const account of result.accounts) {
          ActivityLogService.record({
            category: 'codex',
            action: 'add',
            target: buildCodexActivityTarget(account),
            outcome: 'success',
            message: 'Codex account added.',
            metadata: {
              accountId: account.accountId,
              workspaceId: account.workspace?.id ?? null,
            },
          });
        }
        return result;
      } catch (error) {
        ActivityLogService.record({
          category: 'codex',
          action: 'login-complete',
          target: 'codex',
          outcome: 'failure',
          message: error instanceof Error ? error.message : 'Codex login completion failed.',
        });
        throw toCodexRpcError(error);
      }
    }),

  cancelCodexLogin: os
    .input(
      z.object({
        sessionId: z.string().min(1),
      }),
    )
    .output(z.void())
    .handler(async ({ input }) => {
      await CodexService.cancelCodexLogin(input.sessionId);
    }),

  refreshCodexAccount: os
    .input(
      z.object({
        id: z.string().min(1),
      }),
    )
    .output(CodexAccountRecordSchema)
    .handler(async ({ input }) => {
      try {
        const account = await CodexService.refreshCodexAccount(input.id);
        ActivityLogService.record({
          category: 'codex',
          action: 'refresh',
          target: buildCodexActivityTarget(account),
          outcome: 'success',
          message: 'Codex account refreshed.',
          metadata: { accountId: account.accountId, workspaceId: account.workspace?.id ?? null },
        });
        return account;
      } catch (error) {
        ActivityLogService.record({
          category: 'codex',
          action: 'refresh',
          target: input.id,
          outcome: 'failure',
          message: error instanceof Error ? error.message : 'Codex refresh failed.',
        });
        throw toCodexRpcError(error);
      }
    }),

  refreshAllCodexAccounts: os.output(z.array(CodexAccountRecordSchema)).handler(async () => {
    try {
      const accounts = await CodexService.refreshAllCodexAccounts();
      ActivityLogService.record({
        category: 'codex',
        action: 'refresh-all',
        target: 'codex',
        outcome: 'success',
        message: 'All Codex accounts refreshed.',
        metadata: { count: accounts.length },
      });
      return accounts;
    } catch (error) {
      ActivityLogService.record({
        category: 'codex',
        action: 'refresh-all',
        target: 'codex',
        outcome: 'failure',
        message: error instanceof Error ? error.message : 'Codex refresh-all failed.',
      });
      throw toCodexRpcError(error);
    }
  }),

  activateCodexAccount: os
    .input(CodexActivationRequestSchema)
    .output(CodexAccountActivationResultSchema)
    .handler(async ({ input }) => {
      try {
        const activation = await CodexService.activateCodexAccount(
          input.accountId,
          input.transactionId,
        );
        ActivityLogService.record({
          category: 'codex',
          action: 'activate',
          target: buildCodexActivityTarget(activation.account),
          outcome: activation.operationStatus === 'completed' ? 'success' : 'failure',
          message:
            activation.operationStatus === 'completed'
              ? 'Codex account activated.'
              : 'Codex account activation blocked.',
          metadata: {
            accountId: activation.account.accountId,
            workspaceId: activation.account.workspace?.id ?? null,
            appliedRuntimeId: activation.appliedRuntimeId,
            deferredUntilIdeRestart: activation.deferredUntilIdeRestart,
            reasonCode: activation.reasonCode,
          },
        });
        return activation;
      } catch (error) {
        ActivityLogService.record({
          category: 'codex',
          action: 'activate',
          target: input.accountId,
          outcome: 'failure',
          message: 'Codex account activation failed.',
        });
        throw toCodexRpcError(error);
      }
    }),

  resolveCodexAccountSwitchRecovery: os
    .output(CodexSwitchRecoveryResultSchema)
    .handler(async () => {
      try {
        const result = await CodexService.resolveCodexAccountSwitchRecovery();
        ActivityLogService.record({
          category: 'codex',
          action: 'switch-recovery',
          target: result.activeAccountRef ?? 'codex',
          outcome:
            result.outcome === 'cleared' || result.outcome === 'not_required' ? 'success' : 'info',
          message:
            result.outcome === 'cleared'
              ? 'Codex account switch lock cleared after runtime verification.'
              : `Codex account switch recovery returned ${result.outcome}.`,
          metadata: {
            outcome: result.outcome,
            clearedTransactionId: result.clearedTransactionId,
            bridgeState: result.snapshot.state,
          },
        });
        return result;
      } catch (error) {
        ActivityLogService.record({
          category: 'codex',
          action: 'switch-recovery',
          target: 'codex',
          outcome: 'failure',
          message: error instanceof Error ? error.message : 'Codex switch recovery failed.',
        });
        throw toCodexRpcError(error);
      }
    }),

  setCodexAccountPriority: os
    .input(z.strictObject({ id: z.string().min(1), priority: CodexAccountPrioritySchema }))
    .output(z.void())
    .handler(async ({ input }) => {
      try {
        await CodexService.setCodexAccountPriority(input.id, input.priority);
      } catch (error) {
        throw toCodexRpcError(error);
      }
    }),

  deleteCodexAccount: os
    .input(
      z.object({
        id: z.string().min(1),
      }),
    )
    .output(z.void())
    .handler(async ({ input }) => {
      try {
        const existingAccount = (await CodexService.listCodexAccounts()).find(
          (account) => account.id === input.id,
        );
        await CodexService.deleteCodexAccount(input.id);
        ActivityLogService.record({
          category: 'codex',
          action: 'delete',
          target: existingAccount ? buildCodexActivityTarget(existingAccount) : input.id,
          outcome: 'success',
          message: 'Codex account deleted.',
          metadata: existingAccount
            ? {
                accountId: existingAccount.accountId,
                workspaceId: existingAccount.workspace?.id ?? null,
              }
            : { id: input.id },
        });
      } catch (error) {
        ActivityLogService.record({
          category: 'codex',
          action: 'delete',
          target: input.id,
          outcome: 'failure',
          message: error instanceof Error ? error.message : 'Codex delete failed.',
        });
        throw toCodexRpcError(error);
      }
    }),
});
