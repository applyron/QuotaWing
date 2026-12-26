import type {
  CodexAccountActivationResult,
  CodexActivationRequest,
  CodexActivationStatus,
  CodexAccountRecord,
  CodexLoginCompleteResult,
  CodexLoginStartResult,
  CodexCurrentStatus,
} from '../codex/types';
import type { CodexSwitchRecoveryResult } from '../codex/codexAccountSwitchCoordinator';
import type { AppConfig } from '../types/config';
import type { ServiceHealthSummary } from '../types/dashboard';
import type { ActivityEventCategory, ActivityEventListResult } from '../types/operations';
import type { ExternalNavigationIntent } from '../utils/externalNavigation';
import type { RemovalMode, RemovalStatus } from '../removal/service';

export interface IPCClient {
  window: {
    minimizeWindow(): Promise<void>;
    maximizeWindow(): Promise<void>;
    closeWindow(): Promise<void>;
  };
  theme: {
    setThemeMode(mode: 'light' | 'dark' | 'system'): Promise<'light' | 'dark' | 'system'>;
  };
  app: {
    currentPlatfom(): Promise<NodeJS.Platform>;
    appVersion(): Promise<string>;
    getServiceHealthSummary(): Promise<ServiceHealthSummary>;
    checkCredentialStorage(): Promise<ServiceHealthSummary>;
  };
  config: {
    load(): Promise<AppConfig>;
    save(config: AppConfig): Promise<void>;
  };
  operations: {
    listActivityEvents(
      input?: {
        limit?: number;
        offset?: number;
        categories?: ActivityEventCategory[];
      } | null,
    ): Promise<ActivityEventListResult>;
  };
  codex: {
    getCurrentStatus(input?: { refresh?: boolean } | null): Promise<CodexCurrentStatus>;
    refreshCurrentStatus(): Promise<CodexCurrentStatus>;
    listCodexAccounts(): Promise<CodexAccountRecord[]>;
    startCodexLogin(input?: { accountId?: string | null } | null): Promise<CodexLoginStartResult>;
    startCodexDeviceCodeLogin(
      input?: { accountId?: string | null } | null,
    ): Promise<CodexLoginStartResult>;
    completeCodexLogin(input: { sessionId: string }): Promise<CodexLoginCompleteResult>;
    cancelCodexLogin(input: { sessionId: string }): Promise<void>;
    refreshCodexAccount(input: { id: string }): Promise<CodexAccountRecord>;
    refreshAllCodexAccounts(): Promise<CodexAccountRecord[]>;
    activateCodexAccount(input: {
      accountId: string;
      transactionId: string;
    }): Promise<CodexAccountActivationResult>;
    getCodexActivationStatus(input: CodexActivationRequest): Promise<CodexActivationStatus>;
    resolveCodexAccountSwitchRecovery(): Promise<CodexSwitchRecoveryResult>;
    setCodexAccountPriority(input: { id: string; priority: number }): Promise<void>;
    deleteCodexAccount(input: { id: string }): Promise<void>;
  };
  removal: {
    status(): Promise<RemovalStatus>;
    prepare(input: { mode: RemovalMode; confirmation?: string }): Promise<RemovalStatus>;
  };
  system: {
    update(
      command: import('../types/update').UpdateCommand,
    ): Promise<import('../types/update').UpdateView>;
    backup(
      input: import('../types/protection').BackupAction,
    ): Promise<import('../types/protection').BackupResult>;
    history(
      input: import('../types/protection').HistoryAction,
    ): Promise<import('../types/protection').HistoryResult>;
    telegram(
      input: import('../types/telegram').TelegramAction,
    ): Promise<import('../types/telegram').TelegramView>;
    setRotationExclusions(keys: string[] | null): Promise<void>;
    dismissRecovery(): Promise<void>;
    desktopStatus(): Promise<import('../types/desktop').DesktopSummary>;
    launchDesktop(): Promise<import('../types/desktop').DesktopSummary>;
    openDiagnostics(): Promise<void>;
    openExternalUrl(input: { url: string; intent: ExternalNavigationIntent }): Promise<void>;
  };
}
