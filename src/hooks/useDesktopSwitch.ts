import { rotationExclusions } from '@/codex/accountPreferences';
import { ipc } from '@/ipc/manager';
import { useEffect, useEffectEvent, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useAccountNotifications } from './useAccountNotifications';
import { useTheme } from '@/components/theme-provider';
import { useCodexAccountOverview } from './useCodexAccountOverview';
import { useRefreshAllCodexAccounts, useRefreshCodexStatus } from './useCodex';
import { availableTarget, type DesktopCommand } from '@/codex/desktopSwitch';
import { buildDesktopSnapshot } from '@/codex/desktopSnapshot';
import { normalizeAppLanguage } from '@/utils/language';

export function useDesktopSwitch(openAccounts: () => void, isDashboard: () => boolean) {
  const { i18n } = useTranslation();
  const { resolvedTheme } = useTheme();
  const {
    accounts,
    allAccounts,
    prefs,
    unavailable,
    statusQuery,
    accountsQuery,
    status,
    live,
    now,
    activateMutation,
    canRecommend,
    credentialStorageReady,
    recoveryRequired,
    switchInProgress,
  } = useCodexAccountOverview(true);
  useEffect(() => {
    let cancelled = false;
    let retry: ReturnType<typeof setTimeout>;
    const sync = () => {
      void ipc.client.system
        .setRotationExclusions(unavailable ? null : rotationExclusions(prefs))
        .catch(() => {
          if (!cancelled) retry = setTimeout(sync, 2000);
        });
    };
    sync();
    return () => {
      cancelled = true;
      clearTimeout(retry);
    };
  }, [prefs, unavailable]);
  const refresh = useRefreshAllCodexAccounts();
  const refreshCurrent = useRefreshCodexStatus();
  const activation = activateMutation.activation;
  const state =
    recoveryRequired || activation.canRetry || activation.trackingUnavailable
      ? 'recovery'
      : switchInProgress || refresh.isPending || refreshCurrent.isPending
        ? 'busy'
        : status?.pendingRuntimeApply
          ? 'pending'
          : canRecommend
            ? 'ready'
            : 'blocked';
  useAccountNotifications(
    allAccounts,
    prefs,
    isDashboard,
    status?.session.state === 'requires_login',
    unavailable ||
      !accountsQuery.data ||
      !status ||
      accountsQuery.isError ||
      statusQuery.isError ||
      switchInProgress ||
      recoveryRequired ||
      refresh.isPending,
  );
  const language = normalizeAppLanguage(i18n.language);
  const dark = resolvedTheme === 'dark';
  const refreshAllowed =
    credentialStorageReady &&
    !refresh.isPending &&
    !refreshCurrent.isPending &&
    !switchInProgress &&
    !recoveryRequired;
  const input = useMemo(
    () =>
      ({
        accounts: accountsQuery.isError ? [] : accounts,
        status,
        live,
        now,
        language,
        dark,
        state,
        refreshAllowed,
      }) as const,
    [accountsQuery.isError, accounts, status, live, now, language, dark, state, refreshAllowed],
  );
  const snapshot = useMemo(() => buildDesktopSnapshot(input), [input]);
  useEffect(() => {
    window.electron.publishDesktop(snapshot);
  }, [snapshot]);

  const handle = useEffectEvent(async (command: DesktopCommand) => {
    if (command.kind === 'accounts') {
      openAccounts();
      return true;
    }
    if (command.kind === 'refresh') {
      if (!input.refreshAllowed) return false;
      if (input.accounts.length) await refresh.mutateAsync();
      else await refreshCurrent.mutateAsync();
      return true;
    }
    // Re-evaluate at confirmation time, even if the hidden window's timer was throttled.
    if (!availableTarget(buildDesktopSnapshot({ ...input, now: Date.now() }), command.id))
      return false;
    const result = await activateMutation.mutateAsync(command.id);
    return (
      result.operationStatus === 'completed' &&
      (result.reasonCode === 'completed' || result.reasonCode === 'already_applied')
    );
  });
  useEffect(() => window.electron.onDesktopCommand((command) => handle(command)), []);
  return snapshot;
}
