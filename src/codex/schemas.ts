import { z } from 'zod';

const CodexAvailabilityReasonSchema = z.enum([
  'ready',
  'unsupported_platform',
  'ide_not_found',
  'extension_not_found',
  'codex_cli_not_found',
  'app_server_unavailable',
  'not_signed_in',
  'unknown_error',
]);

const CodexRuntimeIdSchema = z.enum(['global-local']);

const CodexAppServerProcessKindSchema = z.enum([
  'global',
  'vscode-extension',
  'editor',
  'ai-agent',
  'custom-home',
  'unknown',
]);

const CodexAppServerProcessFingerprintSchema = z.object({
  pid: z.number(),
  ppid: z.number().nullable(),
  startedAt: z.number().nullable(),
  command: z.string(),
  codexHome: z.string().nullable(),
  kind: CodexAppServerProcessKindSchema,
});

const CodexQuotaWindowSchema = z.object({
  measuredAt: z.int().positive().optional(),
  source: z.enum(['read', 'event']).optional(),
  usedPercent: z.number(),
  resetsAt: z.number().nullable(),
  windowDurationMins: z.number().nullable(),
});

const CodexQuotaCreditsSnapshotSchema = z.object({
  hasCredits: z.boolean(),
  unlimited: z.boolean(),
  balance: z.string().nullable(),
});

export const CodexQuotaSnapshotSchema = z.object({
  weeklyOnly: z.boolean().optional(),
  ordinaryUsageAllowed: z.boolean().optional(),
  workspaceLimitReached: z.boolean().optional(),
  stale: z.boolean().optional(),
  availableResets: z.number().int().nonnegative().optional(),
  limitId: z.string().nullable(),
  limitName: z.string().nullable(),
  planType: z.string().nullable(),
  primary: CodexQuotaWindowSchema.nullable(),
  secondary: CodexQuotaWindowSchema.nullable(),
  credits: CodexQuotaCreditsSnapshotSchema.nullable(),
});

const CodexSessionSnapshotSchema = z.object({
  state: z.enum(['ready', 'requires_login', 'unavailable']),
  accountType: z.enum(['chatgpt', 'apiKey']).nullable(),
  authMode: z.enum(['chatgpt', 'apikey', 'chatgptAuthTokens']).nullable(),
  email: z.string().nullable(),
  planType: z.string().nullable(),
  requiresOpenaiAuth: z.boolean(),
  serviceTier: z.string().nullable(),
  agentMode: z.string().nullable(),
  lastUpdatedAt: z.number(),
});

const CodexInstallationStatusSchema = z.object({
  platformSupported: z.boolean(),
  available: z.boolean(),
  reason: CodexAvailabilityReasonSchema,
  idePath: z.string().nullable(),
  ideVersion: z.string().nullable(),
  extensionPath: z.string().nullable(),
  extensionVersion: z.string().nullable(),
  codexCliPath: z.string().nullable(),
  extensionId: z.string().nullable(),
});

const CodexRuntimeStatusSchema = z.object({
  id: CodexRuntimeIdSchema,
  displayName: z.string(),
  installation: CodexInstallationStatusSchema,
  session: CodexSessionSnapshotSchema,
  liveAccountIdentityKey: z.string().nullable().default(null),
  quota: CodexQuotaSnapshotSchema.nullable(),
  quotaByLimitId: z.record(z.string(), CodexQuotaSnapshotSchema).nullable(),
  authFilePath: z.string().nullable(),
  stateDbPath: z.string().nullable(),
  storagePath: z.string().nullable(),
  authLastUpdatedAt: z.number().nullable(),
  extensionStateUpdatedAt: z.number().nullable(),
  lastUpdatedAt: z.number(),
});

export const CodexPendingRuntimeApplySchema = z.object({
  runtimeId: CodexRuntimeIdSchema,
  recordId: z.string(),
  requestedAt: z.number().default(() => Date.now()),
  expectedActiveAccountId: z.string().nullable().optional(),
  blockedProcesses: z.array(CodexAppServerProcessFingerprintSchema).optional(),
  appliedAt: z.number().nullable().optional(),
  appliedAuthFingerprint: z.string().nullable().optional(),
  appliedAuthIdentityKey: z.string().nullable().optional(),
  appliedAuthMtimeMs: z.number().nullable().optional(),
  transactionId: z.string().nullable().optional(),
  coordinationPhase: z
    .enum(['preparing', 'committing', 'verifying', 'rolling_back', 'recovery_required'])
    .nullable()
    .optional(),
  source: z.literal('manager').nullable().optional(),
});

export const CodexAccountSwitchResultCodeSchema = z.enum([
  'completed',
  'already_applied',
  'switch_in_progress',
  'account_not_found',
  'external_process',
  'verification_failed',
  'rolled_back',
  'rollback_failed',
  'state_uncertain',
]);

export const CodexSwitchRecoveryOutcomeSchema = z.enum([
  'cleared',
  'not_required',
  'switch_in_progress',
  'no_active_account',
  'verification_failed',
]);

const CodexAccountBridgeSnapshotSchema = z.object({
  state: z.enum([
    'idle',
    'preparing',
    'blocked',
    'switching',
    'verifying',
    'rolling_back',
    'completed',
    'recovery_required',
  ]),
  transactionId: z.string().nullable(),
  source: z.literal('manager').nullable(),
  targetAccountRef: z.string().nullable(),
  reasonCode: CodexAccountSwitchResultCodeSchema.nullable(),
  updatedAt: z.number(),
});

export const CodexSwitchRecoveryResultSchema = z.object({
  outcome: CodexSwitchRecoveryOutcomeSchema,
  clearedTransactionId: z.string().nullable(),
  activeAccountRef: z.string().nullable(),
  snapshot: CodexAccountBridgeSnapshotSchema,
});

export const CodexCurrentStatusSchema = z.object({
  installation: CodexInstallationStatusSchema,
  session: CodexSessionSnapshotSchema,
  liveAccountIdentityKey: z.string().nullable().default(null),
  quota: CodexQuotaSnapshotSchema.nullable(),
  quotaByLimitId: z.record(z.string(), CodexQuotaSnapshotSchema).nullable(),
  isProcessRunning: z.boolean(),
  lastUpdatedAt: z.number(),
  fromCache: z.boolean(),
  activeRuntimeId: CodexRuntimeIdSchema.nullable(),
  requiresRuntimeSelection: z.boolean(),
  hasRuntimeMismatch: z.boolean(),
  pendingRuntimeApply: CodexPendingRuntimeApplySchema.nullable().default(null),
  runtimes: z.array(CodexRuntimeStatusSchema),
  accountBridge: CodexAccountBridgeSnapshotSchema.optional(),
});

const CodexAuthTokensSchema = z.object({
  id_token: z.string(),
  access_token: z.string(),
  refresh_token: z.string(),
  account_id: z.string(),
});

export const CodexAuthFileSchema = z.object({
  auth_mode: z.string().nullable(),
  OPENAI_API_KEY: z.string().nullable(),
  tokens: CodexAuthTokensSchema.nullable(),
  last_refresh: z.string().nullable(),
});

export const CodexWorkspaceSummarySchema = z.object({
  id: z.string(),
  title: z.string().nullable(),
  role: z.string().nullable(),
  isDefault: z.boolean(),
});

const CodexAccountSnapshotSchema = z.object({
  session: CodexSessionSnapshotSchema,
  quota: CodexQuotaSnapshotSchema.nullable(),
  quotaByLimitId: z.record(z.string(), CodexQuotaSnapshotSchema).nullable(),
  lastUpdatedAt: z.number(),
});

export const CodexAccountPrioritySchema = z.int().min(-1).max(1);

export const CodexAccountRecordSchema = z.object({
  priority: CodexAccountPrioritySchema.optional(),
  lastQuotaDropAt: z.int().positive().max(8640000000000000).nullable().optional(),
  id: z.string(),
  email: z.string().nullable(),
  label: z.string().nullable(),
  accountId: z.string(),
  authMode: z.string().nullable(),
  workspace: CodexWorkspaceSummarySchema.nullable().optional().default(null),
  isActive: z.boolean(),
  sortOrder: z.number(),
  createdAt: z.number(),
  updatedAt: z.number(),
  lastRefreshedAt: z.number().nullable(),
  snapshot: CodexAccountSnapshotSchema.nullable(),
});

export const CodexAccountActivationResultSchema = z.object({
  account: CodexAccountRecordSchema,
  appliedRuntimeId: CodexRuntimeIdSchema.nullable(),
  didRestartIde: z.boolean(),
  deferredUntilIdeRestart: z.boolean(),
  transactionId: z.string(),
  operationStatus: z.enum(['completed', 'blocked', 'failed', 'recovery_required']),
  reasonCode: CodexAccountSwitchResultCodeSchema,
});

export const CodexActivationRequestSchema = z.object({
  accountId: z.string().min(1),
  transactionId: z.string().min(1).max(128),
});

export const CodexActivationStatusSchema = z.discriminatedUnion('state', [
  CodexActivationRequestSchema.extend({ state: z.literal('pending') }),
  CodexActivationRequestSchema.extend({ state: z.literal('unknown') }),
  CodexActivationRequestSchema.extend({
    state: z.literal('completed'),
    result: CodexAccountActivationResultSchema,
  }),
  CodexActivationRequestSchema.extend({
    state: z.literal('failed'),
    errorCode: z.string().regex(/^CODEX_[A-Z_]+$/),
  }),
]);

export const CodexLoginStartResultSchema = z.discriminatedUnion('mode', [
  z.object({
    sessionId: z.string(),
    mode: z.literal('browser'),
    authUrl: z.string(),
    expiresAt: z.number().nullable(),
  }),
  z.object({
    sessionId: z.string(),
    mode: z.literal('device-code'),
    verificationUrl: z.string(),
    userCode: z.string(),
    expiresAt: z.number().nullable(),
  }),
]);

export const CodexLoginCompleteResultSchema = z.object({
  status: z.literal('completed'),
  accounts: z.array(CodexAccountRecordSchema),
});
