export type CodexRuntimeId = 'global-local';

export type CodexAppServerProcessKind =
  'global' | 'vscode-extension' | 'editor' | 'ai-agent' | 'custom-home' | 'unknown';

export interface CodexAppServerProcessFingerprint {
  pid: number;
  ppid: number | null;
  startedAt: number | null;
  command: string;
  codexHome: string | null;
  kind: CodexAppServerProcessKind;
}

export interface CodexPendingRuntimeApply {
  runtimeId: CodexRuntimeId;
  recordId: string;
  requestedAt: number;
  expectedActiveAccountId?: string | null;
  blockedProcesses?: CodexAppServerProcessFingerprint[];
  appliedAt?: number | null;
  appliedAuthFingerprint?: string | null;
  appliedAuthIdentityKey?: string | null;
  appliedAuthMtimeMs?: number | null;
  transactionId?: string | null;
  coordinationPhase?:
    'preparing' | 'committing' | 'verifying' | 'rolling_back' | 'recovery_required' | null;
  source?: 'manager' | null;
}

export type CodexAccountSwitchResultCode =
  | 'completed'
  | 'already_applied'
  | 'switch_in_progress'
  | 'account_not_found'
  | 'external_process'
  | 'verification_failed'
  | 'rolled_back'
  | 'rollback_failed'
  | 'state_uncertain';

type CodexAccountBridgePhase =
  | 'idle'
  | 'preparing'
  | 'blocked'
  | 'switching'
  | 'verifying'
  | 'rolling_back'
  | 'completed'
  | 'recovery_required';

export interface CodexAccountBridgeSnapshot {
  state: CodexAccountBridgePhase;
  transactionId: string | null;
  source: 'manager' | null;
  targetAccountRef: string | null;
  reasonCode: CodexAccountSwitchResultCode | null;
  updatedAt: number;
}

export type CodexAvailabilityReason =
  | 'ready'
  | 'unsupported_platform'
  | 'ide_not_found'
  | 'extension_not_found'
  | 'codex_cli_not_found'
  | 'app_server_unavailable'
  | 'not_signed_in'
  | 'unknown_error';

export interface CodexQuotaWindow {
  measuredAt?: number;
  source?: 'read' | 'event';
  usedPercent: number;
  resetsAt: number | null;
  windowDurationMins: number | null;
}

interface CodexQuotaCreditsSnapshot {
  hasCredits: boolean;
  unlimited: boolean;
  balance: string | null;
}

export interface CodexQuotaSnapshot {
  weeklyOnly?: boolean;
  ordinaryUsageAllowed?: boolean;
  workspaceLimitReached?: boolean;
  stale?: boolean;
  availableResets?: number;
  limitId: string | null;
  limitName: string | null;
  planType: string | null;
  primary: CodexQuotaWindow | null;
  secondary: CodexQuotaWindow | null;
  credits: CodexQuotaCreditsSnapshot | null;
}

export interface CodexSessionSnapshot {
  state: 'ready' | 'requires_login' | 'unavailable';
  accountType: 'chatgpt' | 'apiKey' | null;
  authMode: 'chatgpt' | 'apikey' | 'chatgptAuthTokens' | null;
  email: string | null;
  planType: string | null;
  requiresOpenaiAuth: boolean;
  serviceTier: string | null;
  agentMode: string | null;
  lastUpdatedAt: number;
}

export interface CodexInstallationStatus {
  platformSupported: boolean;
  available: boolean;
  reason: CodexAvailabilityReason;
  idePath: string | null;
  ideVersion: string | null;
  extensionPath: string | null;
  extensionVersion: string | null;
  codexCliPath: string | null;
  extensionId: string | null;
}

export interface CodexRuntimeStatus {
  id: CodexRuntimeId;
  displayName: string;
  installation: CodexInstallationStatus;
  session: CodexSessionSnapshot;
  liveAccountIdentityKey: string | null;
  quota: CodexQuotaSnapshot | null;
  quotaByLimitId: Record<string, CodexQuotaSnapshot> | null;
  authFilePath: string | null;
  stateDbPath: string | null;
  storagePath: string | null;
  authLastUpdatedAt: number | null;
  extensionStateUpdatedAt: number | null;
  lastUpdatedAt: number;
}

export interface CodexCurrentStatus {
  installation: CodexInstallationStatus;
  session: CodexSessionSnapshot;
  liveAccountIdentityKey: string | null;
  quota: CodexQuotaSnapshot | null;
  quotaByLimitId: Record<string, CodexQuotaSnapshot> | null;
  isProcessRunning: boolean;
  lastUpdatedAt: number;
  fromCache: boolean;
  activeRuntimeId: CodexRuntimeId | null;
  requiresRuntimeSelection: boolean;
  hasRuntimeMismatch: boolean;
  pendingRuntimeApply: CodexPendingRuntimeApply | null;
  runtimes: CodexRuntimeStatus[];
  accountBridge?: CodexAccountBridgeSnapshot;
}

interface CodexAuthTokens {
  id_token: string;
  access_token: string;
  refresh_token: string;
  account_id: string;
}

export interface CodexAuthFile {
  auth_mode: string | null;
  OPENAI_API_KEY: string | null;
  tokens: CodexAuthTokens | null;
  last_refresh: string | null;
}

export interface CodexWorkspaceSummary {
  id: string;
  title: string | null;
  role: string | null;
  isDefault: boolean;
}

export interface CodexAccountSnapshot {
  session: CodexSessionSnapshot;
  quota: CodexQuotaSnapshot | null;
  quotaByLimitId: Record<string, CodexQuotaSnapshot> | null;
  lastUpdatedAt: number;
}

export interface CodexAccountRecord {
  priority?: number;
  lastQuotaDropAt?: number | null;
  id: string;
  email: string | null;
  label: string | null;
  accountId: string;
  authMode: string | null;
  workspace: CodexWorkspaceSummary | null;
  isActive: boolean;
  sortOrder: number;
  createdAt: number;
  updatedAt: number;
  lastRefreshedAt: number | null;
  snapshot: CodexAccountSnapshot | null;
}

export interface CodexAccountApplyResult {
  account: CodexAccountRecord;
  appliedRuntimeId: CodexRuntimeId | null;
  didRestartIde: boolean;
  deferredUntilIdeRestart: boolean;
}

export interface CodexAccountActivationResult extends CodexAccountApplyResult {
  transactionId: string;
  operationStatus: 'completed' | 'blocked' | 'failed' | 'recovery_required';
  reasonCode: CodexAccountSwitchResultCode;
}

export interface CodexActivationRequest {
  accountId: string;
  transactionId: string;
}

export type CodexActivationStatus = CodexActivationRequest &
  (
    | { state: 'pending' | 'unknown' }
    | { state: 'completed'; result: CodexAccountActivationResult }
    | { state: 'failed'; errorCode: string }
  );

export type CodexLoginStartResult =
  | {
      sessionId: string;
      mode: 'browser';
      authUrl: string;
      expiresAt: number | null;
    }
  | {
      sessionId: string;
      mode: 'device-code';
      verificationUrl: string;
      userCode: string;
      expiresAt: number | null;
    };

export type CodexLoginCompleteResult = {
  status: 'completed';
  accounts: CodexAccountRecord[];
};

export interface CodexAdapterContract {
  getInstallationStatus(): Promise<CodexInstallationStatus>;
  getCurrentStatus(options?: { refresh?: boolean }): Promise<CodexCurrentStatus>;
}
