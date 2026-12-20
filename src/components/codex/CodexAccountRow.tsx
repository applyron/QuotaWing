import { getLatestAccountRefreshTime } from '@/codex/codexAccounts';
import { AccountMarks } from './AccountOrganization';
import type { AccountPreference } from '@/codex/accountPreferences';
import {
  Archive,
  Star,
  ArrowUp,
  ArrowDown,
  Ellipsis,
  Loader2,
  RefreshCcw,
  Trash2,
  ArrowRightLeft,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { CodexQuotaMeters, CodexResetCount } from './CodexQuotaMeter';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { getCodexHealthState } from '@/codex/codexHealth';
import { getCodexAccountDisplayIdentity } from '@/codex/codexIdentity';
import type { CodexAccountRecord } from '@/codex/types';

export function CodexAccountRow({
  account,
  now,
  recoveryRequired,
  selected,
  detailsSelected,
  runtimeBlocked,
  activatePending,
  refreshPending,
  activationQueued,
  onDetails,
  onSelect,
  onActivate,
  onRefresh,
  onReauth,
  onDelete,
  entry,
  onFavorite,
  onArchive,
  moveUp,
  moveDown,
  formatDate,
}: {
  account: CodexAccountRecord;
  now: number;
  recoveryRequired: boolean;
  selected: boolean;
  detailsSelected: boolean;
  runtimeBlocked: boolean;
  activatePending: boolean;
  refreshPending: boolean;
  activationQueued: boolean;
  onDetails: (id: string, trigger: HTMLElement) => void;
  onSelect: (checked: boolean) => void;
  onActivate: (id: string) => void;
  onRefresh: (id: string) => void;
  onReauth: (id: string) => void;
  onDelete: (id: string) => void;
  entry: AccountPreference;
  onFavorite: () => void;
  onArchive: () => void;
  moveUp?: () => void;
  moveDown?: () => void;
  formatDate: (value: number | null | undefined) => string;
}) {
  const { t } = useTranslation();
  const identity = getCodexAccountDisplayIdentity({
    ...account,
    planType: account.snapshot?.session.planType,
  });
  const health = getCodexHealthState(account, now);
  const requiresLogin = account.snapshot?.session.state === 'requires_login';
  return (
    <tr
      data-account-ref={account.id}
      tabIndex={0}
      aria-label={t('codex.details.openFor', { identity })}
      onClick={(event) => onDetails(account.id, event.currentTarget)}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return;
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          onDetails(account.id, event.currentTarget);
        }
      }}
      className={`group cursor-pointer transition-colors duration-200 outline-none hover:bg-[var(--hud-surface-hover)] focus-visible:bg-[var(--hud-success-soft-bg)] ${detailsSelected ? 'bg-[var(--hud-info-soft-bg)]' : ''}`}
    >
      <td className="px-4 py-3" onClick={(event) => event.stopPropagation()}>
        <Checkbox
          checked={selected}
          onCheckedChange={(value) => onSelect(value === true)}
          aria-label={t('a11y.selectAccount', { target: identity })}
        />
      </td>
      <td className="min-w-0 px-3 py-3">
        <div className="flex items-center gap-3">
          <span aria-hidden className="account-avatar">
            {Array.from(identity)[0]?.toUpperCase()}
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex items-baseline gap-1.5">
              <span className="text-foreground truncate font-semibold" title={identity}>
                {identity}
              </span>
              <span className="text-muted-foreground truncate text-xs">
                {account.snapshot?.session.planType}
              </span>
            </div>
            {account.email && account.email !== identity && (
              <div className="text-muted-foreground mt-1 truncate text-xs" title={account.email}>
                {account.email}
              </div>
            )}
            <AccountMarks entry={entry} />
          </div>
        </div>
        {(moveUp || moveDown) && (
          <div className="mt-1 flex gap-1" onClick={(event) => event.stopPropagation()}>
            <Button
              variant="outline"
              size="icon"
              className="size-7"
              disabled={!moveUp}
              aria-label={t('codex.organize.up', { identity })}
              onClick={moveUp}
            >
              <ArrowUp />
            </Button>
            <Button
              variant="outline"
              size="icon"
              className="size-7"
              disabled={!moveDown}
              aria-label={t('codex.organize.down', { identity })}
              onClick={moveDown}
            >
              <ArrowDown />
            </Button>
          </div>
        )}
      </td>
      <td className="account-optional-column px-2 py-3">
        <span
          className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold ${health === 'ready' ? 'border-transparent text-[var(--hud-success)]' : health === 'limited' ? 'border-[var(--hud-warning-soft-border)] bg-[var(--hud-warning-soft-bg)]' : 'border-[var(--hud-danger-soft-border)] bg-[var(--hud-danger-soft-bg)]'}`}
        >
          <span className="h-1.5 w-1.5 rounded-full bg-current" />
          {requiresLogin ? t('codex.filter.requires_login') : t(`codex.health.${health}`)}
        </span>
      </td>
      <td className="account-quotas px-2 py-3">
        <div className="grid gap-2">
          <CodexQuotaMeters account={account} now={now} compact />
        </div>
      </td>
      <td className="account-resets px-2 py-3 text-center">
        <CodexResetCount account={account} now={now} compact />
      </td>
      <td className="account-date text-muted-foreground px-2 py-3 text-xs tabular-nums">
        <span className="account-date-label">{t('codex.columns.updated')} </span>
        {formatDate(getLatestAccountRefreshTime(account))}
      </td>
      <td className="account-buttons px-2 py-3" onClick={(event) => event.stopPropagation()}>
        <div className="flex items-center justify-end gap-1">
          {requiresLogin ? (
            <Button
              size="sm"
              variant="outline"
              disabled={runtimeBlocked}
              onClick={() => onReauth(account.id)}
              aria-label={t('codex.actions.reauth') + ' · ' + identity}
            >
              {t('codex.actions.login')}
            </Button>
          ) : health === 'attention' ? (
            <Button
              size="sm"
              variant="outline"
              disabled={runtimeBlocked || refreshPending}
              onClick={() => onRefresh(account.id)}
            >
              {t('action.retry')}
            </Button>
          ) : (
            <Button
              size="sm"
              data-switch=""
              className="h-8 gap-1.5 px-2.5 shadow-none"
              onClick={() => onActivate(account.id)}
              disabled={runtimeBlocked || recoveryRequired || activatePending || activationQueued}
              aria-label={
                activationQueued
                  ? t('codex.actions.pendingActivation')
                  : `${t('codex.actions.activate')}: ${identity}`
              }
            >
              {activatePending ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <ArrowRightLeft className="h-3.5 w-3.5" />
              )}
              <span
                className="max-w-[88px] truncate"
                title={activationQueued ? t('codex.actions.pendingActivation') : undefined}
              >
                {activationQueued
                  ? t('codex.actions.pendingActivation')
                  : t('codex.actions.activate')}
              </span>
            </Button>
          )}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className="h-8 w-8"
                aria-label={t('codex.actions.more', { identity })}
              >
                <Ellipsis className="h-4 w-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={onFavorite}>
                <Star className="mr-2 size-4" />
                {entry.favorite ? t('codex.organize.unfavorite') : t('codex.organize.add')}
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={activationQueued || activatePending || recoveryRequired}
                onSelect={onArchive}
              >
                <Archive className="mr-2 size-4" />
                {t('codex.organize.archive')}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              {!requiresLogin && health === 'attention' && (
                <DropdownMenuItem
                  disabled={
                    runtimeBlocked || recoveryRequired || activatePending || activationQueued
                  }
                  onSelect={() => onActivate(account.id)}
                >
                  <ArrowRightLeft className="mr-2 h-4 w-4" />
                  {t('codex.actions.activate')}
                </DropdownMenuItem>
              )}
              <DropdownMenuItem
                onSelect={() => onRefresh(account.id)}
                disabled={refreshPending || runtimeBlocked}
              >
                <RefreshCcw className={`mr-2 h-4 w-4 ${refreshPending ? 'animate-spin' : ''}`} />{' '}
                {t('codex.actions.refresh')}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => onReauth(account.id)} disabled={runtimeBlocked}>
                <RefreshCcw className="mr-2 h-4 w-4" /> {t('codex.actions.reauth')}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                className="text-destructive focus:text-destructive"
                onSelect={() => onDelete(account.id)}
              >
                <Trash2 className="mr-2 h-4 w-4" /> {t('codex.delete')}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </td>
    </tr>
  );
}
