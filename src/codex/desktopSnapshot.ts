import {
  normalizeCodexAgentMode,
  normalizeCodexServiceTier,
  prettifyCodexValue,
} from './codexMetadata';
import { getTrayTexts } from '../ipc/tray/i18n';
import { readCodexQuota } from './codexQuota';
import { getCodexAccountDisplayIdentity } from './codexIdentity';
import { recommendSwitch } from './codexRecommendation';
import type { CodexAccountRecord, CodexCurrentStatus } from './types';
import type { DesktopRow, DesktopSnapshot } from './desktopSwitch';
import { formatQuota } from '../localization/quota';

export function buildDesktopSnapshot(input: {
  accounts: CodexAccountRecord[];
  status?: CodexCurrentStatus;
  now: number;
  language: DesktopSnapshot['language'];
  dark: boolean;
  live: boolean;
  state: DesktopSnapshot['state'];
  refreshAllowed: boolean;
}): DesktopSnapshot {
  const { accounts, status, now, language, dark, live, state, refreshAllowed } = input;
  function quotaFields(
    source: CodexAccountRecord['snapshot'],
    login = false,
  ): Pick<DesktopRow, 'health' | 'quota'> {
    const quota = readCodexQuota(source, now);
    let health: DesktopRow['health'] = 'ready';
    if (login || source?.session.state === 'requires_login') health = 'login';
    else if (quota.state === 'exhausted') health = 'exhausted';
    else if (quota.state !== 'current' || source?.session.state !== 'ready') health = 'unknown';
    else if (quota.limited) health = 'limited';
    return {
      health,
      quota: quota.windows.map((window) => {
        const { label, value, reset } = formatQuota(window, language);
        return {
          summary: label + ' · ' + value,
          reset,
          remaining: window.remaining,
          kind: window.kind,
        };
      }),
    };
  }
  function summarize(account: CodexAccountRecord): DesktopRow {
    const { snapshot, accountId } = account;
    const identity = getCodexAccountDisplayIdentity({
      ...account,
      planType: snapshot?.session.planType,
    });
    const name =
      identity === accountId && accountId.length > 8
        ? accountId.slice(0, 4) + '••••' + accountId.slice(-4)
        : identity;
    return {
      id: account.id,
      name: name.slice(0, 512),
      detail: [account.email, account.workspace?.title, snapshot?.session.planType]
        .filter((value) => value && value !== name)
        .join(' · ')
        .slice(0, 512),
      ...quotaFields(
        snapshot ?? (account.isActive && live ? (status ?? null) : null),
        account.isActive && status?.session.state === 'requires_login',
      ),
    };
  }
  const active = accounts.find((account) => account.isActive);
  const suggestion = state === 'ready' ? recommendSwitch(accounts, now) : null;
  const recommended = suggestion?.account.id ?? null;
  const rows = accounts.filter((account) => !account.isActive).map(summarize);
  rows.sort(
    (a, b) =>
      Number(b.id === recommended) - Number(a.id === recommended) ||
      Number(b.health === 'ready') - Number(a.health === 'ready'),
  );
  const current = active
    ? summarize(active)
    : status?.session.email
      ? {
          id: 'current',
          name: status.session.email.slice(0, 512),
          detail: status.session.planType ?? '',
          ...quotaFields(status),
        }
      : null;
  const details =
    status && (live || !active)
      ? getSessionDetails(status, getTrayTexts(language)).map((text) => text.slice(0, 512))
      : [];
  return {
    active: current,
    details,
    rows,
    hasAccounts: accounts.length > 0,
    recommended,
    recommendationReason: suggestion
      ? getTrayTexts(language).reasons[suggestion.reason]
      : undefined,
    live,
    language,
    dark,
    state,
    refreshAllowed,
  };
}

function getSessionDetails(
  status: CodexCurrentStatus,
  texts: ReturnType<typeof getTrayTexts>,
): string[] {
  const quota = status.quota;
  const formatServiceTier = (value: string | null | undefined) => {
    const normalized = normalizeCodexServiceTier(value);
    if (normalized === 'fast') return texts.fast;
    if (normalized === 'flex') return texts.flex;
    if (normalized === 'priority') return texts.priority;
    if (normalized === 'standard') return texts.standard;
    return prettifyCodexValue(normalized) || texts.unknown_quota;
  };
  const formatAgentMode = (value: string | null | undefined) => {
    const normalized = normalizeCodexAgentMode(value);
    if (normalized === 'full-access') return texts.full_access;
    if (normalized === 'read-only') return texts.read_only;
    if (normalized === 'workspace-write') return texts.workspace_write;
    if (normalized === 'danger-full-access') return texts.danger_full_access;
    return prettifyCodexValue(normalized) || texts.unknown_quota;
  };
  return [
    `${texts.service_tier}: ${formatServiceTier(status.session.serviceTier || status.session.planType)}`,
    `${texts.agent_mode}: ${formatAgentMode(status.session.agentMode)}`,

    `${texts.credits}: ${
      quota?.credits?.unlimited ? texts.unlimited : (quota?.credits?.balance ?? texts.unknown_quota)
    }`,
  ];
}
