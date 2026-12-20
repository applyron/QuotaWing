import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AccountMarks } from './codex/AccountOrganization';
import {
  accountSorts,
  moveAccount,
  preferenceFor,
  preferenceKey,
  type AccountPreference,
} from '@/codex/accountPreferences';
import type { CodexAccountRecord } from '@/codex/types';
import { Archive, Star, Plus, RefreshCcw, Search, ShieldAlert, Trash2 } from 'lucide-react';
import { CodexAccountBridgeStrip } from '@/components/codex/CodexAccountBridgeStrip';
import { CodexAccountDetails } from '@/components/codex/CodexAccountDetails';
import { CodexRecommendation } from '@/components/codex/CodexRecommendation';
import { CodexAccountRow } from '@/components/codex/CodexAccountRow';
import { CodexAccountsSkeleton } from '@/components/codex/CodexAccountsSkeleton';
import {
  CodexDeleteAccountsDialog,
  type BulkDeleteAccount,
  type BulkDeleteResult,
} from '@/components/codex/CodexDeleteAccountsDialog';
import { CodexEmptyState } from '@/components/codex/CodexEmptyState';
import { CodexLoginDialog } from '@/components/codex/CodexLoginDialog';
import { CodexQuotaMeters, CodexResetCount } from '@/components/codex/CodexQuotaMeter';
import {
  filterAndSortCodexAccounts,
  maskCodexAccountId,
  reconcileVisibleSelection,
  type CodexAccountFilter,
  type CodexAccountSort,
} from '@/components/codex/accountViewModel';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useToast } from '@/components/ui/use-toast';
import {
  useDeleteCodexAccount,
  useRefreshAllCodexAccounts,
  useRefreshCodexAccount,
  useRefreshCodexStatus,
} from '@/hooks/useCodex';
import { accountIdentity, useCodexAccountOverview } from '@/hooks/useCodexAccountOverview';
import { useCheckCredentialStorage, usePlatform } from '@/hooks/useServiceHealth';
import { readCodexQuota } from '@/codex/codexQuota';
import { APP_SHORTCUT_EVENTS, getAppShortcutLabel } from '@/utils/appShortcuts';
import { getLocalizedErrorMessage } from '@/utils/errorMessages';

const CREDENTIAL_STORAGE_PLATFORM_MESSAGE_KEYS = {
  linux: 'codex.security.platform.linux',
  win32: 'codex.security.platform.win32',
  generic: 'codex.security.platform.generic',
} as const;

export function CodexAccountPanel() {
  const { t, i18n } = useTranslation();
  const { toast } = useToast();
  const {
    accountsQuery,
    statusQuery,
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
    now,
    credentialStorageReady,
    actionsBlocked,
    switchInProgress,
    recoveryRequired,
    canRecommend,
    activateMutation,
    handleActivate,
  } = useCodexAccountOverview();
  const platformQuery = usePlatform();
  const checkCredentialStorageMutation = useCheckCredentialStorage();
  const refreshAllMutation = useRefreshAllCodexAccounts();
  const refreshAccountMutation = useRefreshCodexAccount();
  const refreshStatusMutation = useRefreshCodexStatus();
  const deleteMutation = useDeleteCodexAccount();
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<CodexAccountFilter>('all');
  const { sort } = prefs;
  const [favorites, setFavorites] = useState(false);
  const [selectedGroup, setGroup] = useState('');
  const groups = [
    ...new Set(accounts.map((row) => preferenceFor(prefs, row).group).filter(Boolean)),
  ].sort();
  const group = groups.includes(selectedGroup) ? selectedGroup : '';
  const [showArchive, setArchive] = useState(false);
  const viewingArchive = showArchive && archived.length > 0;
  function updateEntry(account: CodexAccountRecord, patch: Partial<AccountPreference>) {
    if (
      patch.archived &&
      (account.isActive || switchInProgress || status?.pendingRuntimeApply?.recordId === account.id)
    )
      return;
    const entry = { ...preferenceFor(prefs, account), ...patch };
    if (
      save({ ...prefs, entries: { ...prefs.entries, [preferenceKey(account)]: entry } }) &&
      patch.archived === false &&
      archived.length === 1
    )
      setArchive(false);
  }
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [detailsAccountId, setDetailsAccountId] = useState<string | null>(null);
  const detailsTriggerRef = useRef<HTMLElement | null>(null);
  const [loginDialogOpen, setLoginDialogOpen] = useState(false);
  const [loginTargetAccountId, setLoginTargetAccountId] = useState<string | null>(null);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [deleteTargets, setDeleteTargets] = useState<BulkDeleteAccount[]>([]);
  const [bulkResult, setBulkResult] = useState<BulkDeleteResult | null>(null);
  const visibleAccounts = useMemo(
    () =>
      viewingArchive
        ? []
        : filterAndSortCodexAccounts(
            inactiveAccounts,
            { query, filter, sort, prefs, favorites, group },
            now,
          ),
    [filter, inactiveAccounts, query, sort, now, prefs, favorites, group, viewingArchive],
  );
  const detailsAccount = accounts.find((account) => account.id === detailsAccountId) ?? null;
  const selectableIds = visibleAccounts.map((account) => account.id);
  const visibleSelectedIds = selectableIds.filter((id) => selectedIds.has(id));
  const allVisibleSelected =
    selectableIds.length > 0 && visibleSelectedIds.length === selectableIds.length;
  const canAddAccount = Boolean(
    installation?.available && installation?.codexCliPath && credentialStorageReady,
  );
  const refreshShortcutLabel = getAppShortcutLabel('refreshAccounts');
  const selectionEligibleIds = useMemo(
    () => new Set(visibleAccounts.map(({ id }) => id)),
    [visibleAccounts],
  );
  const openReauth = (id: string) => {
    setLoginTargetAccountId(id);
    setLoginDialogOpen(true);
  };
  const activeNeedsLogin =
    activeAccount?.snapshot?.session.state === 'requires_login' ||
    status?.session.state === 'requires_login';
  const refreshError =
    refreshAccountMutation.error || refreshAllMutation.error || refreshStatusMutation.error;
  useEffect(() => {
    setSelectedIds((previous) => {
      const next = reconcileVisibleSelection(previous, selectionEligibleIds);
      return next.size === previous.size ? previous : next;
    });
  }, [selectionEligibleIds]);

  const handleRefreshAll = useCallback(() => {
    if (!credentialStorageReady || refreshAllMutation.isPending) return;
    refreshAllMutation.mutate();
  }, [credentialStorageReady, refreshAllMutation]);

  useEffect(() => {
    const refresh = () => handleRefreshAll();
    const login = () => {
      if (!credentialStorageReady) {
        return;
      }
      setLoginTargetAccountId(null);
      setLoginDialogOpen(true);
    };
    window.addEventListener(APP_SHORTCUT_EVENTS.refreshCodexAccounts, refresh);
    window.addEventListener(APP_SHORTCUT_EVENTS.openCodexLogin, login);
    return () => {
      window.removeEventListener(APP_SHORTCUT_EVENTS.refreshCodexAccounts, refresh);
      window.removeEventListener(APP_SHORTCUT_EVENTS.openCodexLogin, login);
    };
  }, [credentialStorageReady, handleRefreshAll]);

  const showAccountDetails = (accountId: string, trigger: HTMLElement) => {
    detailsTriggerRef.current = trigger;
    setDetailsAccountId(accountId);
  };
  const formatDate = (value: number | null | undefined) =>
    value
      ? new Intl.DateTimeFormat(i18n.language, {
          day: '2-digit',
          month: '2-digit',
          hourCycle: 'h23',
          hour: '2-digit',
          minute: '2-digit',
        }).format(value)
      : '—';

  const refreshOne = (id: string) => refreshAccountMutation.mutate(id);
  const activeIdentity = activeAccount ? accountIdentity(activeAccount) : '';
  const openDeleteDialog = (ids: string[]) => {
    setDeleteTargets(
      ids.map((id) => {
        const account = accounts.find((item) => item.id === id);
        return {
          id,
          identity: account ? accountIdentity(account) : maskCodexAccountId(id),
        };
      }),
    );
    setBulkResult(null);
    setDeleteDialogOpen(true);
  };

  const runDelete = async (targets = deleteTargets) => {
    const initial: BulkDeleteResult = {
      total: targets.length,
      completed: 0,
      succeeded: [],
      failed: [],
      skipped: [],
      running: true,
    };
    setBulkResult(initial);
    const result = {
      ...initial,
      succeeded: [] as BulkDeleteAccount[],
      failed: [] as BulkDeleteAccount[],
      skipped: [] as BulkDeleteAccount[],
    };
    for (const target of targets) {
      const account = accounts.find((item) => item.id === target.id);
      if (!account || account.isActive) {
        result.skipped.push(target);
      } else {
        try {
          await deleteMutation.mutateAsync(target.id);
          result.succeeded.push(target);
        } catch {
          result.failed.push(target);
        }
      }
      result.completed += 1;
      setBulkResult({
        ...result,
        succeeded: [...result.succeeded],
        failed: [...result.failed],
        skipped: [...result.skipped],
      });
    }
    if (result.succeeded.length) {
      const removed = new Set(
        allAccounts
          .filter((account) => result.succeeded.some((target) => target.id === account.id))
          .map(preferenceKey),
      );
      const entries = Object.fromEntries(
        Object.entries(prefs.entries).filter(([key]) => !removed.has(key)),
      );
      save({ ...prefs, entries, order: prefs.order.filter((key) => !removed.has(key)) });
    }
    result.running = false;
    setBulkResult({
      ...result,
      succeeded: [...result.succeeded],
      failed: [...result.failed],
      skipped: [...result.skipped],
    });
    setSelectedIds(new Set(result.failed.map((account) => account.id)));
  };

  const toggleAllVisible = () => {
    setSelectedIds((previous) => {
      const next = new Set(previous);
      if (allVisibleSelected) selectableIds.forEach((id) => next.delete(id));
      else selectableIds.forEach((id) => next.add(id));
      return next;
    });
  };

  if (statusQuery.isLoading || (accountsQuery.isLoading && !accountsQuery.data)) {
    return <CodexAccountsSkeleton />;
  }

  return (
    <div className="space-y-4 pb-8">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="flex items-center gap-3">
          {t('accounts.title')}{' '}
          <span
            className="bg-muted text-muted-foreground rounded-lg px-2.5 py-1 text-sm tracking-normal"
            title={t('codex.toolbar.title', { count: allAccounts.length })}
          >
            {allAccounts.length}
          </span>
        </h1>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"

            onClick={handleRefreshAll}
            disabled={
              !credentialStorageReady || refreshAllMutation.isPending || accounts.length === 0
            }
            aria-label={t('codex.actions.refreshAll')}
            title={`${t('codex.actions.refreshAll')} (${refreshShortcutLabel})`}
          >
            <RefreshCcw
              className={`h-4 w-4 ${refreshAllMutation.isPending ? 'animate-spin' : ''}`}
            />
            <span className="hidden sm:inline">{t('codex.actions.refreshAll')}</span>
          </Button>
          <Button
            onClick={() => {
              setLoginTargetAccountId(null);
              setLoginDialogOpen(true);
            }}
            disabled={!canAddAccount}
          >
            <Plus className="h-4 w-4" /> {t('codex.addAccount')}
          </Button>
        </div>
      </header>
      <div className="compare-accounts">
        {activeAccount ? (
          <section className="relative min-w-0 px-5 py-4" data-testid="active-account-strip">
            <div className="relative flex flex-wrap items-center gap-4">
              <div className="min-w-0 flex-[1_1_165px]">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs font-semibold text-[var(--hud-success)]">
                  <span className="h-2 w-2 rounded-full bg-[var(--hud-success)]" />
                  {t('codex.activeStrip.label')}
                  <span className="text-muted-foreground font-normal">
                    {activeAccount.snapshot?.session.planType}
                  </span>
                </div>
                <AccountMarks entry={preferenceFor(prefs, activeAccount)} />
                <button
                  type="button"
                  className="mt-1 block max-w-full truncate rounded text-left text-lg font-semibold hover:underline"
                  aria-label={t('codex.details.openFor', { identity: activeIdentity })}
                  onClick={(event) => showAccountDetails(activeAccount.id, event.currentTarget)}
                >
                  {activeIdentity}
                </button>
                {activeAccount.email && activeAccount.email !== activeIdentity && (
                  <div className="text-muted-foreground mt-0.5 truncate text-xs">
                    {activeAccount.email}
                  </div>
                )}
              </div>
              <div className="grid min-w-0 flex-[2_1_290px] grid-cols-[repeat(auto-fit,minmax(min(100%,132px),1fr))] gap-4">
                <CodexQuotaMeters account={activeAccount} now={now} />
              </div>
              <CodexResetCount account={activeAccount} now={now} />
            </div>
            {activeNeedsLogin ||
            recoveryRequired ||
            ['stale', 'missing'].includes(readCodexQuota(activeAccount.snapshot, now).state) ? (
              <div className="relative mt-3 flex flex-wrap items-center gap-2 text-sm">
                {activeNeedsLogin ? t('codex.filter.requires_login') : null}
                {!activeNeedsLogin && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={actionsBlocked || refreshAccountMutation.isPending}
                    onClick={() => refreshOne(activeAccount.id)}
                  >
                    {t('codex.actions.refresh')}
                  </Button>
                )}
                <Button
                  size="sm"
                  disabled={!canAddAccount || actionsBlocked}
                  onClick={() => openReauth(activeAccount.id)}
                >
                  {t('codex.actions.reauth')}
                </Button>
              </div>
            ) : null}
          </section>
        ) : null}

        {canRecommend && !viewingArchive && (
          <CodexRecommendation accounts={inactiveAccounts} now={now} onActivate={handleActivate} />
        )}
      </div>
      {refreshError ? (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--hud-warning-soft-border)] bg-[var(--hud-warning-soft-bg)] p-4 text-sm"
        >
          <div className="min-w-0 flex-1 basis-48">
            <strong>{t('codex.toast.refreshFailedTitle')}</strong>
            <p>
              {getLocalizedErrorMessage(refreshError, t)} {t('codex.refreshHelp')}
            </p>
          </div>
          <Button
            size="sm"
            variant="outline"
            disabled={actionsBlocked && !refreshStatusMutation.error}
            onClick={() => {
              if (refreshAccountMutation.error && refreshAccountMutation.variables)
                refreshOne(refreshAccountMutation.variables);
              else if (refreshAllMutation.error) handleRefreshAll();
              else refreshStatusMutation.mutate();
            }}
          >
            {t('action.retry')}
          </Button>
        </div>
      ) : null}

      <CodexAccountBridgeStrip
        snapshot={status?.accountBridge}
        activation={activateMutation.activation}
        onRetryActivation={activateMutation.retryPending}
      />

      {!credentialStorageReady ? (
        <section
          className="flex flex-col gap-3 rounded-xl border border-[var(--hud-danger-soft-border)] bg-[var(--hud-danger-soft-bg)] p-4 min-[720px]:flex-row min-[720px]:items-center min-[720px]:justify-between"
          role="alert"
          data-testid="credential-storage-alert"
        >
          <div className="flex min-w-0 items-start gap-3">
            <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-[var(--hud-danger)]" />
            <div className="min-w-0">
              <div className="text-sm font-semibold">{t('codex.security.unavailableTitle')}</div>
              <p className="text-muted-foreground mt-1 text-sm break-words">
                {t('codex.security.unavailableDescription')}{' '}
                {t(
                  CREDENTIAL_STORAGE_PLATFORM_MESSAGE_KEYS[
                    platformQuery.data === 'win32' || platformQuery.data === 'linux'
                      ? platformQuery.data
                      : 'generic'
                  ],
                )}
              </p>
            </div>
          </div>
          <Button
            variant="outline"
            size="sm"
            className="shrink-0"
            onClick={() => checkCredentialStorageMutation.mutate()}
            disabled={checkCredentialStorageMutation.isPending}
          >
            <RefreshCcw
              className={`h-4 w-4 ${checkCredentialStorageMutation.isPending ? 'animate-spin' : ''}`}
            />
            {t('codex.security.retry')}
          </Button>
        </section>
      ) : null}

      <section
        className="operational-panel overflow-hidden"
        data-testid="codex-account-table-surface"
      >
        <div className="border-b border-[var(--hud-border-soft)] p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            {!viewingArchive && (
              <div className="flex min-w-0 flex-wrap gap-1" aria-label={t('codex.filter.label')}>
                {(['all', 'ready', 'limited', 'requires_login'] as CodexAccountFilter[]).map(
                  (value) => (
                    <Button
                      key={value}
                      variant="ghost"
                      size="sm"
                      aria-pressed={filter === value}
                      className={
                        filter === value
                          ? 'text-accent-foreground bg-accent'
                          : 'text-muted-foreground'
                      }
                      onClick={() => setFilter(value)}
                    >
                      {t(`codex.filter.${value}`)}
                    </Button>
                  ),
                )}
              </div>
            )}{' '}
            <div className="flex flex-wrap items-center gap-1">
              <Button
                variant={favorites && !viewingArchive ? 'secondary' : 'ghost'}
                size="sm"
                aria-pressed={favorites && !viewingArchive}
                onClick={() => {
                  setArchive(false);
                  setFavorites(viewingArchive || !favorites);
                }}
              >
                <Star className={favorites && !viewingArchive ? 'fill-current' : ''} />
                {t('codex.organize.favorites')}
              </Button>
              {groups.length > 0 && !viewingArchive && (
                <Select
                  value={group ? 'group:' + group : 'all'}
                  onValueChange={(value) => setGroup(value === 'all' ? '' : value.slice(6))}
                >
                  <SelectTrigger className="h-8 max-w-48" aria-label={t('codex.organize.group')}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">{t('codex.organize.groups')}</SelectItem>
                    {groups.map((name) => (
                      <SelectItem key={name} value={'group:' + name}>
                        {name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
              <Button
                variant={viewingArchive ? 'secondary' : 'ghost'}
                size="sm"
                disabled={!archived.length}
                aria-pressed={viewingArchive}
                onClick={() => setArchive(!viewingArchive)}
              >
                <Archive />
                {t('codex.organize.archived')} ({archived.length})
              </Button>
              {viewingArchive && (
                <Button variant="outline" size="sm" onClick={() => setArchive(false)}>
                  {t('codex.organize.back')}
                </Button>
              )}
            </div>
          </div>

          {unavailable && (
            <p role="alert" className="my-2 text-sm">
              {t('codex.organize.failed')}
            </p>
          )}
          {!viewingArchive && (
            <div className="mt-3 grid grid-cols-[minmax(0,1fr)_auto] gap-3 min-[920px]:grid-cols-[minmax(200px,1fr)_auto_165px]">
              <div className="relative">
                <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-[var(--hud-text-subtle)]" />
                <Input
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder={t('codex.search.placeholder')}
                  aria-label={t('codex.search.label')}
                  className="bg-background h-10 pl-9"
                />
              </div>
              <div className="text-muted-foreground hidden self-center text-xs min-[920px]:block">
                {t('codex.autoRefresh')}
              </div>
              <Select
                value={sort}
                onValueChange={(value) => save({ ...prefs, sort: value as CodexAccountSort })}
              >
                <SelectTrigger className="h-10" aria-label={t('codex.sort.label')}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {accountSorts.map((value) => (
                    <SelectItem key={value} value={value}>
                      {t(`codex.sort.${value}`)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
        </div>

        {accountsQuery.isError ? (
          <div
            className="m-4 rounded-xl border border-[var(--hud-danger-soft-border)] bg-[var(--hud-danger-soft-bg)] p-4"
            role="alert"
          >
            <div className="text-sm font-semibold">{t('codex.states.queryFailed.title')}</div>
            <p className="text-muted-foreground mt-1 text-sm">
              {getLocalizedErrorMessage(accountsQuery.error, t)}
            </p>
            <Button
              variant="outline"
              size="sm"
              className="mt-3"
              onClick={() => void accountsQuery.refetch()}
            >
              <RefreshCcw className="h-4 w-4" /> {t('action.retry')}
            </Button>
          </div>
        ) : viewingArchive ? (
          <div className="divide-y" data-testid="archived-accounts">
            {archived.map((account) => (
              <div key={account.id} className="flex items-center justify-between gap-4 px-5 py-3">
                <div className="min-w-0 text-sm">
                  <div className="truncate font-medium">{accountIdentity(account)}</div>
                  <div className="text-muted-foreground truncate text-xs">{account.email}</div>
                  <AccountMarks entry={preferenceFor(prefs, account)} />
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => updateEntry(account, { archived: false })}
                >
                  {t('codex.organize.restore')}
                </Button>
              </div>
            ))}
          </div>
        ) : allAccounts.length === 0 ? (
          <div className="p-5">
            <CodexEmptyState
              addPending={loginDialogOpen}
              canAddAccount={canAddAccount}
              onAddAccount={() => setLoginDialogOpen(true)}
            />
          </div>
        ) : (
          <div className="account-workspace">
            <div className="min-w-0">
              <table
                className="account-list w-full table-fixed border-collapse text-left text-sm"
                data-testid="codex-account-table"
              >
                <thead className="text-muted-foreground sticky top-0 z-20 bg-[var(--hud-panel-alt)] text-xs">
                  <tr>
                    <th className="w-12 px-4 py-3">
                      <Checkbox
                        checked={allVisibleSelected}
                        onCheckedChange={toggleAllVisible}
                        aria-label={t('codex.batch.selectAll')}
                        disabled={selectableIds.length === 0}
                      />
                    </th>
                    <th className="px-3 py-3 font-medium">{t('codex.columns.identity')}</th>
                    <th className="account-optional-column w-[114px] px-2 py-3 font-medium">
                      {t('codex.columns.health')}
                    </th>
                    <th className="w-[27%] px-2 py-3 font-medium">{t('codex.columns.quota')}</th>
                    <th className="w-[90px] px-2 py-3 text-center font-medium">
                      {t('codex.columns.resets')}
                    </th>
                    <th className="account-date w-[98px] px-2 py-3 font-medium">
                      {t('codex.columns.updated')}
                    </th>
                    <th className="w-[166px] px-2 py-3 text-right font-medium">
                      {t('codex.columns.action')}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--hud-border-soft)]">
                  {visibleAccounts.map((account, index) => (
                    <CodexAccountRow
                      key={account.id}
                      account={account}
                      entry={preferenceFor(prefs, account)}
                      onFavorite={() =>
                        updateEntry(account, {
                          favorite: !preferenceFor(prefs, account).favorite,
                        })
                      }
                      onArchive={() => updateEntry(account, { archived: true })}
                      moveUp={
                        sort === 'custom' && index > 0
                          ? () =>
                              save(
                                moveAccount(
                                  prefs,
                                  allAccounts,
                                  account,
                                  visibleAccounts[index - 1],
                                ),
                              )
                          : undefined
                      }
                      moveDown={
                        sort === 'custom' && index < visibleAccounts.length - 1
                          ? () =>
                              save(
                                moveAccount(
                                  prefs,
                                  allAccounts,
                                  account,
                                  visibleAccounts[index + 1],
                                ),
                              )
                          : undefined
                      }
                      selected={selectedIds.has(account.id)}
                      detailsSelected={detailsAccountId === account.id}
                      now={now}
                      runtimeBlocked={actionsBlocked}
                      recoveryRequired={recoveryRequired}
                      activatePending={
                        activateMutation.isPending && activateMutation.variables === account.id
                      }
                      refreshPending={
                        refreshAccountMutation.isPending &&
                        refreshAccountMutation.variables === account.id
                      }
                      activationQueued={status?.pendingRuntimeApply?.recordId === account.id}
                      onDetails={showAccountDetails}
                      onSelect={(checked) =>
                        setSelectedIds((previous) => {
                          const next = new Set(previous);
                          if (checked) next.add(account.id);
                          else next.delete(account.id);
                          return next;
                        })
                      }
                      onActivate={handleActivate}
                      onRefresh={refreshOne}
                      onReauth={openReauth}
                      onDelete={(id) => openDeleteDialog([id])}
                      formatDate={formatDate}
                    />
                  ))}
                </tbody>
              </table>
              {visibleAccounts.length === 0 ? (
                <div className="text-muted-foreground px-5 py-12 text-center text-sm" role="status">
                  {t('codex.search.empty')}
                </div>
              ) : null}
            </div>
          </div>
        )}

        {selectedIds.size > 0 ? (
          <div
            className="sticky bottom-0 z-20 flex flex-wrap items-center justify-between gap-3 border-t border-[var(--hud-border-soft)] bg-[var(--hud-panel-floating)] px-4 py-3 shadow-sm"
            aria-live="polite"
          >
            <span className="text-sm font-semibold">
              {t('codex.batch.selected', {
                visible: visibleSelectedIds.length,
                total: selectedIds.size,
              })}
            </span>
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="ghost" size="sm" onClick={() => setSelectedIds(new Set())}>
                {t('codex.batch.clear')}
              </Button>
              <Button
                variant="destructive"
                size="sm"
                onClick={() => openDeleteDialog([...selectedIds])}
              >
                <Trash2 className="h-4 w-4" /> {t('codex.batch.delete')}
              </Button>
            </div>
          </div>
        ) : null}
      </section>

      {statusQuery.isError || (installation && !installation.available) ? (
        <div
          className="rounded-xl border border-[var(--hud-warning-soft-border)] bg-[var(--hud-warning-soft-bg)] p-4 text-sm"
          role="alert"
        >
          <div className="font-semibold">{t('codex.installation.unavailableTitle')}</div>
          <div className="text-muted-foreground mt-1">
            {statusQuery.isError
              ? getLocalizedErrorMessage(statusQuery.error, t)
              : t(`codex.availability.${installation?.reason || 'unknown_error'}`)}
          </div>
          <Button
            variant="outline"
            size="sm"
            className="mt-3"
            onClick={() => refreshStatusMutation.mutate()}
          >
            <RefreshCcw className="h-4 w-4" /> {t('action.retry')}
          </Button>
        </div>
      ) : null}

      <Dialog
        open={Boolean(detailsAccount)}
        onOpenChange={(open) => !open && setDetailsAccountId(null)}
      >
        <DialogContent
          className="max-w-3xl p-0"
          data-testid="account-details-drawer"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            const trigger = detailsTriggerRef.current;
            detailsTriggerRef.current = null;
            if (trigger?.isConnected) trigger.focus();
          }}
        >
          <DialogTitle className="sr-only">{t('codex.details.title')}</DialogTitle>
          <DialogDescription className="sr-only">
            {t('codex.details.description')}
          </DialogDescription>
          {detailsAccount ? (
            <CodexAccountDetails account={detailsAccount} now={now} locale={i18n.language} />
          ) : null}
        </DialogContent>
      </Dialog>

      <CodexDeleteAccountsDialog
        open={deleteDialogOpen}
        targets={deleteTargets}
        result={bulkResult}
        onOpenChange={setDeleteDialogOpen}
        onConfirm={() => void runDelete()}
        onRetry={() => void runDelete(bulkResult?.failed ?? [])}
      />

      <CodexLoginDialog
        open={loginDialogOpen}
        accountId={loginTargetAccountId}
        onOpenChange={(open) => {
          setLoginDialogOpen(open);
          if (!open) setLoginTargetAccountId(null);
        }}
        onCompleted={(added) => {
          toast({
            title: loginTargetAccountId
              ? t('codex.toast.reauthCompletedTitle')
              : t('codex.toast.addedTitle'),
            description: added.map(accountIdentity).join(', '),
          });
          setLoginTargetAccountId(null);
        }}
      />
    </div>
  );
}
