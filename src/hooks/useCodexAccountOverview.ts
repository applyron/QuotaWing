import { useAccountPreferences } from './useAccountPreferences';
import { accountLists } from '@/codex/accountPreferences';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useToast } from '@/components/ui/use-toast';
import { useActivateCodexAccount, useCodexAccounts, useCodexStatus } from '@/hooks/useCodex';
import { useQuotaClock } from '@/hooks/useQuotaClock';
import { isCredentialStorageReady, useServiceHealth } from '@/hooks/useServiceHealth';
import {
  reconcileCodexAccountsWithLiveIdentity,
  verifiedCodexIdentity,
} from '@/codex/codexAccounts';
import { getCodexAccountDisplayIdentity, getCodexRecordIdentityKey } from '@/codex/codexIdentity';
import type { CodexAccountRecord } from '@/codex/types';
import { getLocalizedErrorMessage } from '@/utils/errorMessages';

const EMPTY_ACCOUNTS: CodexAccountRecord[] = [];
const STATUS_REFRESH_MS = 5 * 60_000;

export const accountIdentity = (account: CodexAccountRecord) =>
  getCodexAccountDisplayIdentity({ ...account, planType: account.snapshot?.session.planType });

export function useCodexAccountOverview(poll = false) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const activateMutation = useActivateCodexAccount();
  const statusQuery = useCodexStatus({
    enabled: true,
    refresh: false,
    refetchInterval: (query) => {
      if (!poll) return false;
      const phase = query.state.data?.accountBridge?.state;
      return phase && ['preparing', 'switching', 'verifying', 'rolling_back'].includes(phase)
        ? 1_000
        : STATUS_REFRESH_MS;
    },
  });
  const accountsQuery = useCodexAccounts();
  const now = useQuotaClock([
    statusQuery.data,
    ...(accountsQuery.data ?? []).map((account) => account.snapshot),
  ]);
  const serviceHealthQuery = useServiceHealth(poll);
  const status = statusQuery.data;
  const liveIdentity = statusQuery.isError ? null : verifiedCodexIdentity(status);
  const installation = status?.installation;
  const allAccounts = useMemo(
    () =>
      reconcileCodexAccountsWithLiveIdentity(accountsQuery.data ?? EMPTY_ACCOUNTS, liveIdentity),
    [accountsQuery.data, liveIdentity],
  );
  const { prefs, save, unavailable } = useAccountPreferences();
  const { visible: accounts, archived } = useMemo(
    () => accountLists(allAccounts, prefs),
    [allAccounts, prefs],
  );
  const activeAccount = accounts.find((account) => account.isActive) ?? null;
  const inactiveAccounts = useMemo(
    () => accounts.filter((account) => !account.isActive),
    [accounts],
  );
  const credentialStorageReady = isCredentialStorageReady(serviceHealthQuery.data);
  const runtimeBlocked = !installation?.available || !credentialStorageReady;
  const bridgeBusy = Boolean(
    status?.accountBridge &&
    ['preparing', 'switching', 'verifying', 'rolling_back'].includes(status.accountBridge.state),
  );
  const recoveryRequired = status?.accountBridge?.state === 'recovery_required';
  const switchInProgress =
    bridgeBusy || activateMutation.isPending || activateMutation.activation.trackingUnavailable;
  const actionsBlocked = runtimeBlocked || switchInProgress;

  const live = Boolean(
    !switchInProgress &&
    !recoveryRequired &&
    activeAccount &&
    getCodexRecordIdentityKey(activeAccount) === liveIdentity,
  );
  const canRecommend =
    !actionsBlocked &&
    !recoveryRequired &&
    !accountsQuery.isError &&
    !statusQuery.isError &&
    !serviceHealthQuery.isError &&
    !status?.pendingRuntimeApply &&
    !status?.hasRuntimeMismatch &&
    !status?.requiresRuntimeSelection;

  const handleActivate = (id: string) => {
    activateMutation.mutate(id, {
      onSuccess: (result) => {
        const completed =
          result.operationStatus === 'completed' &&
          (result.reasonCode === 'completed' || result.reasonCode === 'already_applied');
        toast({
          title: completed ? t('codex.toast.activatedTitle') : t('codex.bridge.resultTitle'),
          description: completed
            ? accountIdentity(result.account)
            : t(`codex.bridge.result.${result.reasonCode}`),
          variant: result.operationStatus === 'recovery_required' ? 'destructive' : 'default',
        });
      },
      onError: (error) =>
        toast({
          title: t('codex.toast.activateFailedTitle'),
          description: getLocalizedErrorMessage(error, t),
          variant: 'destructive',
        }),
    });
  };

  return {
    accountsQuery,
    statusQuery,
    serviceHealthQuery,
    status,
    installation,
    accounts,
    allAccounts,
    archived,
    prefs,
    save,
    unavailable,
    activeAccount,
    inactiveAccounts,
    live,
    now,
    credentialStorageReady,
    actionsBlocked,
    recoveryRequired,
    switchInProgress,
    canRecommend,
    activateMutation,
    handleActivate,
  };
}
