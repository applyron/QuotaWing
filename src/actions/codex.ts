import { ipc } from '@/ipc/manager';
import type {
  CodexAccountActivationResult,
  CodexAccountRecord,
  CodexLoginCompleteResult,
  CodexLoginStartResult,
  CodexCurrentStatus,
} from '@/codex/types';
import type { CodexSwitchRecoveryResult } from '@/codex/codexAccountSwitchCoordinator';
import { CodexActivationController } from '@/codex/codexActivationController';

const ACTIVATION_STORAGE_KEY = 'quotawing.pendingCodexActivation';
const activation = new CodexActivationController({
  activate: (request) => ipc.client.codex.activateCodexAccount(request),
  observe: (request) => ipc.client.codex.getCodexActivationStatus(request),
  readPending: () => window.localStorage.getItem(ACTIVATION_STORAGE_KEY),
  writePending: (value) => window.localStorage.setItem(ACTIVATION_STORAGE_KEY, value),
  clearPending: () => window.localStorage.removeItem(ACTIVATION_STORAGE_KEY),
  transactionId: () => globalThis.crypto.randomUUID(),
  wait: () => new Promise((resolve) => setTimeout(resolve, 1_000)),
});

export const getCodexActivationSnapshot = activation.getSnapshot;
export const subscribeCodexActivation = activation.subscribe;
export const resumeCodexActivation = () => activation.resume();
export const retryCodexActivation = () => activation.retry();

export function getCodexCurrentStatus(options?: {
  refresh?: boolean;
}): Promise<CodexCurrentStatus> {
  return ipc.client.codex.getCurrentStatus(options ?? null);
}

export function refreshCodexCurrentStatus(): Promise<CodexCurrentStatus> {
  return ipc.client.codex.refreshCurrentStatus();
}

export function listCodexAccounts(): Promise<CodexAccountRecord[]> {
  return ipc.client.codex.listCodexAccounts();
}

export function startCodexLogin(input?: {
  accountId?: string | null;
}): Promise<CodexLoginStartResult> {
  return ipc.client.codex.startCodexLogin(input ?? null);
}

export function startCodexDeviceCodeLogin(input?: {
  accountId?: string | null;
}): Promise<CodexLoginStartResult> {
  return ipc.client.codex.startCodexDeviceCodeLogin(input ?? null);
}

export function completeCodexLogin(sessionId: string): Promise<CodexLoginCompleteResult> {
  return ipc.client.codex.completeCodexLogin({ sessionId });
}

export function cancelCodexLogin(sessionId: string): Promise<void> {
  return ipc.client.codex.cancelCodexLogin({ sessionId });
}

export function refreshCodexAccount(id: string): Promise<CodexAccountRecord> {
  return ipc.client.codex.refreshCodexAccount({ id });
}

export function refreshAllCodexAccounts(): Promise<CodexAccountRecord[]> {
  return ipc.client.codex.refreshAllCodexAccounts();
}

export function activateCodexAccount(id: string): Promise<CodexAccountActivationResult> {
  return activation.activate(id);
}

export function setCodexAccountPriority(input: { id: string; priority: number }): Promise<void> {
  return ipc.client.codex.setCodexAccountPriority(input);
}

export function deleteCodexAccount(id: string): Promise<void> {
  return ipc.client.codex.deleteCodexAccount({ id });
}

export function resolveCodexAccountSwitchRecovery(): Promise<CodexSwitchRecoveryResult> {
  return ipc.client.codex.resolveCodexAccountSwitchRecovery();
}
