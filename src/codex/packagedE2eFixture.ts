import path from 'node:path';
import { observedQuotaDrop } from './codexQuota';
import type { CodexAccountApplyResult, CodexAccountRecord, CodexCurrentStatus } from './types';
import type { ServiceHealthSummary } from '../types/dashboard';
import type { CodexMonitorUpdateEvent } from './codexMonitorUpdateEvent';

const FIXTURE_KEY = 'operational-neon-v1';
const FIXTURE_NOW = /* @__PURE__ */ (() => Number(process.env.QUOTAWING_E2E_NOW) || Date.now())();

export function isPackagedUiFixtureEnvironment(): boolean {
  if (process.env.QUOTAWING_E2E_FIXTURE !== FIXTURE_KEY || process.env.NODE_ENV === 'development') {
    return false;
  }
  return [process.execPath, process.resourcesPath].some((candidate) =>
    candidate.includes(`${path.sep}out${path.sep}e2e${path.sep}`),
  );
}

function makeAccount(index: number): CodexAccountRecord {
  const requiresLogin = index === 7 || index === 11;
  const limited = index === 4 || index === 9;
  const isActive = index === 1;
  const accountId = `fixture-account-${String(index).padStart(2, '0')}-safe`;
  return {
    id: `fixture-record-${String(index).padStart(2, '0')}`,
    email: `operator${index}@example.invalid`,
    label: index === 1 ? 'Ana Operasyon' : index % 3 === 0 ? `Ekip ${index}` : `Codex ${index}`,
    accountId,
    authMode: 'chatgpt',
    workspace:
      index % 3 === 0
        ? {
            id: `fixture-workspace-${index}`,
            title: `Workspace ${index}`,
            role: 'member',
            isDefault: true,
          }
        : null,
    isActive,
    sortOrder: index,
    createdAt: FIXTURE_NOW - index * 86_400_000,
    updatedAt: FIXTURE_NOW - index * 3_600_000,
    lastRefreshedAt: FIXTURE_NOW - index * 30_000,
    snapshot: {
      session: {
        state: requiresLogin ? 'requires_login' : 'ready',
        accountType: 'chatgpt',
        authMode: 'chatgptAuthTokens',
        email: `operator${index}@example.invalid`,
        planType: index % 3 === 0 ? 'team' : index % 2 === 0 ? 'pro' : 'plus',
        requiresOpenaiAuth: requiresLogin,
        serviceTier: 'priority',
        agentMode: 'workspace-write',
        lastUpdatedAt: FIXTURE_NOW - index * 30_000,
      },
      quota: requiresLogin
        ? null
        : {
            limitId: `fixture-limit-${index}`,
            limitName: 'Codex',
            availableResets: index % 3,
            planType: index % 3 === 0 ? 'team' : index % 2 === 0 ? 'pro' : 'plus',
            primary: {
              usedPercent: limited ? 94 : Math.min(82, 18 + index * 5),
              resetsAt: FIXTURE_NOW + (index + 1) * 900_000,
              windowDurationMins: 300,
            },
            secondary: {
              usedPercent: limited ? 91 : Math.min(78, 24 + index * 4),
              resetsAt: FIXTURE_NOW + (index + 2) * 36_000_000,
              windowDurationMins: 10080,
            },
            credits: { hasCredits: false, unlimited: false, balance: null },
          },
      quotaByLimitId: null,
      lastUpdatedAt: FIXTURE_NOW - index * 30_000,
    },
  };
}

let fixtureAccounts = /* @__PURE__ */ Array.from({ length: 12 }, (_, index) =>
  makeAccount(index + 1),
);
let fixtureStatusUpdatedAt = FIXTURE_NOW;

export function listPackagedFixtureAccounts(): CodexAccountRecord[] {
  return fixtureAccounts.map((account) => structuredClone(account));
}

export function getPackagedFixtureStatus(): CodexCurrentStatus {
  const active = fixtureAccounts.find((account) => account.isActive) ?? fixtureAccounts[0];
  return {
    installation: {
      platformSupported: true,
      available: true,
      reason: 'ready',
      idePath: null,
      ideVersion: null,
      extensionPath: null,
      extensionVersion: null,
      codexCliPath: '/fixture/codex',
      extensionId: null,
    },
    session: active.snapshot!.session,
    liveAccountIdentityKey: active.accountId,
    quota: active.snapshot!.quota,
    quotaByLimitId: null,
    isProcessRunning: false,
    lastUpdatedAt: fixtureStatusUpdatedAt,
    fromCache: false,
    activeRuntimeId: 'global-local',
    requiresRuntimeSelection: false,
    hasRuntimeMismatch: false,
    pendingRuntimeApply: null,
    runtimes: [],
  };
}

export function getPackagedFixtureServiceHealthSummary(): ServiceHealthSummary {
  return {
    services: [
      ['config', 'Config'],
      ['security', 'Credential Storage'],
      ['codex_monitor', 'Codex Monitor'],
      ['orpc_transport', 'ORPC Transport'],
    ].map(([id, label]) => ({
      id: id as ServiceHealthSummary['services'][number]['id'],
      label,
      state: 'ready' as const,
      message: null,
      updatedAt: FIXTURE_NOW,
    })),
    hasErrors: false,
    updatedAt: FIXTURE_NOW,
  };
}

export function refreshPackagedFixtureAccount(id: string): CodexAccountRecord {
  const account = fixtureAccounts.find((candidate) => candidate.id === id);
  if (!account) throw new Error('CODEX_ACCOUNT_NOT_FOUND');
  account.lastRefreshedAt = FIXTURE_NOW;
  return structuredClone(account);
}

export function advancePackagedFixtureMonitorSnapshot(): {
  event: CodexMonitorUpdateEvent;
  remainingPercent: number;
} {
  const active = fixtureAccounts.find((account) => account.isActive);
  if (!active?.snapshot?.quota?.primary) {
    throw new Error('E2E_FIXTURE_ACTIVE_ACCOUNT_QUOTA_UNAVAILABLE');
  }

  fixtureStatusUpdatedAt += 60_000;
  const inactive = fixtureAccounts.find(
    (account) => !account.isActive && account.snapshot?.quota?.primary,
  );
  if (inactive?.snapshot?.quota?.primary) {
    inactive.snapshot.quota.availableResets = 4;
    inactive.snapshot.quota.primary.usedPercent = 40;
    inactive.snapshot.lastUpdatedAt = fixtureStatusUpdatedAt;
    inactive.lastRefreshedAt = fixtureStatusUpdatedAt;
  }
  const previous = structuredClone(active.snapshot);
  active.lastRefreshedAt = fixtureStatusUpdatedAt;
  active.snapshot.lastUpdatedAt = fixtureStatusUpdatedAt;
  active.snapshot.session.lastUpdatedAt = fixtureStatusUpdatedAt;
  active.snapshot.quota.primary.usedPercent = Math.min(
    95,
    active.snapshot.quota.primary.usedPercent + 17,
  );

  active.lastQuotaDropAt = observedQuotaDrop(previous, active.snapshot) ?? active.lastQuotaDropAt;

  return {
    event: { outcome: 'refreshed', occurredAt: fixtureStatusUpdatedAt },
    remainingPercent: 100 - active.snapshot.quota.primary.usedPercent,
  };
}

export async function waitForPackagedFixtureActivation(): Promise<void> {
  if (!isPackagedUiFixtureEnvironment()) throw new Error('CODEX_E2E_FIXTURE_UNAVAILABLE');
  const delay = Number(process.env.QUOTAWING_E2E_ACTIVATION_DELAY_MS ?? 0);
  if (!Number.isInteger(delay) || delay < 0 || delay > 10_000) {
    throw new Error('CODEX_E2E_FIXTURE_DELAY_INVALID');
  }
  if (delay) await new Promise<void>((resolve) => setTimeout(resolve, delay));
}

export function activatePackagedFixtureAccount(id: string): CodexAccountApplyResult {
  const account = fixtureAccounts.find((candidate) => candidate.id === id);
  if (!account) throw new Error('CODEX_ACCOUNT_NOT_FOUND');
  fixtureAccounts = fixtureAccounts.map((candidate) => ({
    ...candidate,
    isActive: candidate.id === id,
  }));
  const active = fixtureAccounts.find((candidate) => candidate.id === id)!;
  return {
    account: structuredClone(active),
    appliedRuntimeId: 'global-local',
    didRestartIde: false,
    deferredUntilIdeRestart: false,
  };
}

export function setPackagedFixturePriority(id: string, priority: number) {
  const account = fixtureAccounts.find((candidate) => candidate.id === id);
  if (!account) throw new Error('CODEX_ACCOUNT_NOT_FOUND');
  account.priority = priority;
}

export function deletePackagedFixtureAccount(id: string): void {
  const account = fixtureAccounts.find((candidate) => candidate.id === id);
  if (!account) throw new Error('CODEX_ACCOUNT_NOT_FOUND');
  if (account.isActive) throw new Error('ACTIVE_CODEX_ACCOUNT_DELETE_BLOCKED');
  fixtureAccounts = fixtureAccounts.filter((candidate) => candidate.id !== id);
}
