import { AccountOrganization } from './AccountOrganization';
import { preferenceKey } from '@/codex/accountPreferences';
import { getLatestAccountRefreshTime } from '@/codex/codexAccounts';
import { useSetCodexAccountPriority } from '@/hooks/useCodex';
import { useToast } from '@/components/ui/use-toast';
import { Clock3, Fingerprint, ShieldCheck, Layers } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { CodexQuotaMeters, CodexResetCount } from './CodexQuotaMeter';
import { getCodexHealthState } from '@/codex/codexHealth';
import { getCodexAccountDisplayIdentity, getCodexWorkspaceLabel } from '@/codex/codexIdentity';
import type { CodexAccountRecord } from '@/codex/types';
import { maskCodexAccountId } from './accountViewModel';

export function CodexAccountDetails({
  account,
  locale,
  now,
}: {
  account: CodexAccountRecord;
  locale: string;
  now: number;
}) {
  const { t } = useTranslation();
  const priority = useSetCodexAccountPriority();
  const { toast } = useToast();
  const identity = getCodexAccountDisplayIdentity({
    ...account,
    planType: account.snapshot?.session.planType,
  });
  const health = getCodexHealthState(account, now);
  const workspace = getCodexWorkspaceLabel(account.workspace);
  const formatDate = (value: number | null | undefined) =>
    value
      ? new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(value)
      : '—';

  return (
    <div className="grid sm:grid-cols-2" data-testid="account-details-content">
      <div className="min-w-0 space-y-4 bg-[var(--hud-panel-alt)] p-6">
        <div>
          <div className="text-primary flex items-center gap-2 text-xs font-semibold">
            <Layers className="h-4 w-4" />
            {account.isActive ? t('codex.cardActive') : t('codex.details.title')}
          </div>
          <h2 className="text-foreground mt-2 text-xl leading-7 font-semibold break-words">
            {identity}
          </h2>
          {account.email && account.email !== identity ? (
            <p className="text-muted-foreground mt-1 text-sm break-all">{account.email}</p>
          ) : null}
        </div>

        <div className="space-y-4 border-y py-4">
          <CodexQuotaMeters account={account} now={now} />
          <CodexResetCount account={account} now={now} />
        </div>

        <dl className="divide-y divide-[var(--hud-border-soft)] text-sm">
          <DetailRow
            icon={Clock3}
            label={t('codex.recommend.lastUse')}
            value={
              account.lastQuotaDropAt ? (
                <time dateTime={new Date(account.lastQuotaDropAt).toISOString()}>
                  {formatDate(account.lastQuotaDropAt)}
                </time>
              ) : (
                t('codex.recommend.unknown')
              )
            }
            numeric
          />
          <DetailRow
            icon={ShieldCheck}
            label={t('codex.labels.status')}
            value={
              account.snapshot?.session.state === 'requires_login'
                ? t('codex.filter.requires_login')
                : t(`codex.health.${health}`)
            }
          />
          <DetailRow
            icon={Layers}
            label={t('codex.labels.plan')}
            value={account.snapshot?.session.planType || '—'}
          />
          <DetailRow
            icon={Fingerprint}
            label={t('codex.details.accountId')}
            value={maskCodexAccountId(account.accountId)}
          />
          {workspace ? (
            <DetailRow
              icon={Fingerprint}
              label={t('codex.labels.workspacePrefix')}
              value={workspace}
            />
          ) : null}
          <DetailRow
            icon={Clock3}
            label={t('codex.labels.lastUpdated')}
            value={formatDate(getLatestAccountRefreshTime(account))}
            numeric
          />
        </dl>
      </div>
      <div className="min-w-0 space-y-5 px-6 py-10">
        <fieldset disabled={priority.isPending}>
          <legend className="text-muted-foreground mb-2 text-xs">
            {t('codex.recommend.priority')}
          </legend>
          <div className="grid grid-cols-3 gap-1 rounded-lg border border-[var(--hud-border-soft)] p-1">
            {[t('codex.recommend.low'), t('codex.recommend.normal'), t('codex.recommend.high')].map(
              (label, index) => (
                <label key={label} className="relative cursor-pointer">
                  <input
                    type="radio"
                    name="priority"
                    className="peer absolute inset-0 size-full cursor-pointer opacity-0"
                    checked={(account.priority ?? 0) === index - 1}
                    onChange={() =>
                      priority.mutate(
                        { id: account.id, priority: index - 1 },
                        {
                          onError: () =>
                            toast({
                              title: t('codex.recommend.saveFailed'),
                              variant: 'destructive',
                            }),
                        },
                      )
                    }
                  />
                  <span className="text-muted-foreground peer-checked:bg-primary peer-checked:text-primary-foreground peer-focus-visible:ring-ring block rounded-md px-1 py-2 text-center text-xs font-medium peer-focus-visible:ring-2 peer-disabled:opacity-60">
                    {label}
                  </span>
                </label>
              ),
            )}
          </div>
        </fieldset>
        <AccountOrganization key={preferenceKey(account)} account={account} />
      </div>
    </div>
  );
}

function DetailRow({
  icon: Icon,
  label,
  value,
  numeric = false,
}: {
  icon: typeof Clock3;
  label: string;
  value: React.ReactNode;
  numeric?: boolean;
}) {
  return (
    <div className="grid grid-cols-[20px_1fr] gap-x-2 py-3">
      <Icon className="mt-0.5 h-4 w-4 text-[var(--hud-text-subtle)]" />
      <dt className="text-muted-foreground text-xs">{label}</dt>
      <dd
        className={`text-foreground col-start-2 mt-1 font-medium break-words ${numeric ? 'tabular-nums' : ''}`}
      >
        {value}
      </dd>
    </div>
  );
}
