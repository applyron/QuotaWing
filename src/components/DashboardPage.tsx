import { ResetSchedule } from './ResetSchedule';
import { TaskList } from './TaskList';
import { useRef } from 'react';
import { Link } from '@tanstack/react-router';
import {
  AlertTriangle,
  Bell,
  CheckCircle2,
  ChevronRight,
  Clock3,
  RefreshCcw,
  ShieldCheck,
  Users,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { accountIdentity, useCodexAccountOverview } from '@/hooks/useCodexAccountOverview';
import { CodexAccountBridgeStrip } from '@/components/codex/CodexAccountBridgeStrip';
import { CodexRecommendation } from '@/components/codex/CodexRecommendation';
import { maskCodexAccountId } from '@/components/codex/accountViewModel';
import { readCodexQuota, isQuotaStale } from '@/codex/codexQuota';
import { CodexQuotaMeters, CodexResetCount } from '@/components/codex/CodexQuotaMeter';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useDashboardAlerts } from '@/hooks/useDashboardAlerts';
import { getLatestAccountRefreshTime } from '@/codex/codexAccounts';
import type { CodexAccountRecord } from '@/codex/types';
import { SERVICE_HEALTH_IDS, type ServiceHealthSummary } from '@/types/dashboard';
import { getLocalizedErrorMessage } from '@/utils/errorMessages';
import { normalizeAppLanguage } from '@/utils/language';

export function DashboardPage() {
  const { t, i18n } = useTranslation();
  const overview = useCodexAccountOverview();
  const locale = normalizeAppLanguage(i18n.language, 'en');
  const {
    accountsQuery,
    statusQuery,
    status,
    serviceHealthQuery: serviceQuery,
    accounts,
    activeAccount,
    inactiveAccounts,
    live,
    now,
    canRecommend,
    activateMutation,
    handleActivate,
    switchInProgress,
    recoveryRequired,
  } = overview;
  const serviceDetails = useRef<HTMLDetailsElement>(null);
  const serviceSummary: ServiceHealthSummary = serviceQuery.data ?? {
    services: [],
    hasErrors: false,
    updatedAt: null,
  };
  const localizedServices = serviceSummary.services.map((service) => ({
    ...service,
    label: t(`dashboard.health.services.${service.id}`),
    stateLabel: t(`dashboard.health.states.${service.state}`),
    description: t(`dashboard.health.messages.${service.id}.${service.state}`),
  }));
  const allServicesReady = SERVICE_HEALTH_IDS.every(
    (id) => serviceSummary.services.find((service) => service.id === id)?.state === 'ready',
  );

  const serviceIssues = localizedServices.filter(({ state }) =>
    ['idle', 'degraded', 'unsupported', 'error'].includes(state),
  );
  const alerts = useDashboardAlerts(
    overview,
    serviceIssues.length > 0,
    serviceIssues.some(({ state }) => state === 'error'),
  );
  const showAlerts =
    alerts.length > 0 ||
    (activeAccount &&
      !accountsQuery.isError &&
      !switchInProgress &&
      !recoveryRequired &&
      !activateMutation.activation.errorCode &&
      status?.accountBridge?.state !== 'blocked');

  return (
    <div className="page-shell flex flex-col gap-4" data-testid="dashboard-page">
      <header className="order-first flex flex-wrap items-center justify-between gap-3">
        <h1 className="tracking-tight">{t('dashboard.title')}</h1>
        <Button variant="outline" asChild>
          <Link to="/accounts">
            <Users className="size-4" />
            {t('nav.accounts')} · {accounts.length}
          </Link>
        </Button>
      </header>

      <CodexAccountBridgeStrip
        snapshot={status?.accountBridge}
        activation={activateMutation.activation}
        onRetryActivation={activateMutation.retryPending}
      />
      <div className="flight-panel">
        {accountsQuery.isLoading || statusQuery.isLoading ? (
          <div role="status">
            <p className="text-muted-foreground mb-2 text-sm">{t('accounts.loading')}</p>
            <Skeleton className="h-[252px] rounded-xl" />
          </div>
        ) : accountsQuery.isError ? (
          <StatePanel
            tone="danger"
            title={t('dashboard.states.queryFailed.title')}
            description={getLocalizedErrorMessage(accountsQuery.error, t)}
            action={
              <Button onClick={() => void accountsQuery.refetch()}>
                <RefreshCcw className="h-4 w-4" /> {t('action.retry')}
              </Button>
            }
          />
        ) : activeAccount ? (
          <ActiveAccountSurface account={activeAccount} locale={locale} live={live} now={now} />
        ) : accounts.length > 0 ? (
          <StatePanel
            tone="warning"
            title={t('dashboard.states.noActive.title')}
            description={t('dashboard.states.noActive.description')}
            action={
              <Button asChild>
                <Link to="/accounts">
                  {t('dashboard.states.noActive.action')} <ChevronRight className="h-4 w-4" />
                </Link>
              </Button>
            }
          />
        ) : (
          <StatePanel
            tone="info"
            title={t('dashboard.states.firstUse.title')}
            description={t('dashboard.states.firstUse.description')}
            action={
              <Button asChild>
                <Link to="/accounts">
                  {t('dashboard.states.firstUse.action')} <ChevronRight className="h-4 w-4" />
                </Link>
              </Button>
            }
          />
        )}

        {canRecommend && (
          <CodexRecommendation
            accounts={inactiveAccounts}
            now={now}
            onActivate={handleActivate}
            standalone
          />
        )}
      </div>
      <div className="activity-layout">
        <div className="flex min-w-0 flex-col gap-4">
          {showAlerts ? (
            <aside
              className="operational-panel min-w-0 px-5 py-4"
              aria-label={t('dashboard.operationalAlerts.kicker')}
            >
              <div className="col-span-full flex items-center justify-between pb-3">
                <h2 className="flex items-center gap-2 text-base font-bold">
                  <Bell size={17} />
                  {t('dashboard.operationalAlerts.kicker')}
                </h2>
                {alerts.length > 0 ? (
                  <span className="rounded-full bg-[var(--hud-warning-soft-bg)] px-2 py-1 text-xs font-semibold tabular-nums">
                    {alerts.length}
                  </span>
                ) : null}
              </div>
              {alerts.length === 0 &&
              allServicesReady &&
              !accountsQuery.isLoading &&
              !statusQuery.isLoading ? (
                <div
                  className="col-span-full flex items-center gap-3 rounded-xl border border-[var(--hud-success-soft-border)] bg-[var(--hud-success-soft-bg)] px-4 py-3"
                  data-testid="all-systems-healthy"
                >
                  <CheckCircle2 className="text-primary h-5 w-5 shrink-0" />
                  <div>
                    <div className="text-sm font-semibold">
                      {t('dashboard.operationalAlerts.emptyTitle')}
                    </div>
                    <div className="text-muted-foreground mt-0.5 text-xs">
                      {t('dashboard.operationalAlerts.emptyDescription')}
                    </div>
                  </div>
                </div>
              ) : alerts.length === 0 ? (
                <div
                  className="col-span-full flex items-center gap-3 rounded-xl border border-[var(--hud-info-soft-border)] bg-[var(--hud-info-soft-bg)] px-4 py-3"
                  data-testid="systems-starting"
                >
                  <Clock3 className="text-primary h-5 w-5 shrink-0" />
                  <div>
                    <div className="text-sm font-semibold">
                      {t('dashboard.operationalAlerts.startingTitle')}
                    </div>
                    <div className="text-muted-foreground mt-0.5 text-xs">
                      {t('dashboard.operationalAlerts.startingDescription')}
                    </div>
                  </div>
                </div>
              ) : (
                alerts.map((alert) => (
                  <div key={alert.id} className="group relative border-t py-3 last:pb-1">
                    <div className="flex items-start gap-3">
                      <AlertTriangle
                        className={`mt-0.5 size-4 shrink-0 ${alert.severity === 'critical' ? 'text-[var(--hud-danger)]' : 'text-[var(--hud-warning)]'}`}
                      />
                      <div className="min-w-0 flex-1">
                        <div className="text-sm font-semibold">{alert.title}</div>
                        <div className="text-muted-foreground mt-1 text-xs leading-5 break-words">
                          {alert.description}
                        </div>
                      </div>
                      {alert.to === 'services' ? (
                        <button
                          type="button"
                          aria-label={alert.title}
                          className="focus-visible:outline-ring rounded-md after:absolute after:inset-0 after:rounded-xl focus-visible:outline-2"
                          onClick={() => {
                            const details = serviceDetails.current;
                            if (!details) return;
                            details.open = true;
                            details.querySelector('summary')?.focus();
                            details.scrollIntoView({ block: 'nearest' });
                          }}
                        >
                          <ChevronRight className="size-4" />
                        </button>
                      ) : (
                        <Link
                          to={alert.to}
                          aria-label={alert.title}
                          className="focus-visible:outline-ring rounded-md after:absolute after:inset-0 after:rounded-xl focus-visible:outline-2"
                        >
                          <ChevronRight className="h-4 w-4 shrink-0 transition-transform group-hover:translate-x-0.5" />
                        </Link>
                      )}
                    </div>
                  </div>
                ))
              )}
            </aside>
          ) : null}
          <TaskList />
          <details
            ref={serviceDetails}
            className="operational-panel group"
            data-testid="dashboard-service-health"
          >
            <summary className="focus-visible:outline-ring flex cursor-pointer list-none items-center justify-between gap-4 px-4 py-3 focus-visible:outline-2 focus-visible:outline-offset-[-2px]">
              <span className="flex items-center gap-2 text-sm font-semibold">
                <ShieldCheck className="text-primary h-4 w-4" /> {t('dashboard.health.kicker')}
              </span>
              <span className="text-muted-foreground flex items-center gap-2 text-xs">
                {serviceIssues.length > 0 && (
                  <span className="text-foreground rounded-full bg-[var(--hud-warning-soft-bg)] px-2 py-1">
                    {serviceIssues.length}
                  </span>
                )}
                <ChevronRight className="h-4 w-4 transition-transform group-open:rotate-90" />
              </span>
            </summary>
            <div className="border-t border-[var(--hud-border-soft)] p-4">
              <div className="text-muted-foreground mb-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                {serviceQuery.isError ? (
                  t('dashboard.health.unavailable')
                ) : (
                  <span>
                    {t('dashboard.health.lastUpdated')} ·{' '}
                    {formatDate(serviceSummary.updatedAt, locale)}
                  </span>
                )}
                <Button
                  size="sm"
                  variant="outline"
                  disabled={serviceQuery.isFetching}
                  onClick={() => void serviceQuery.refetch()}
                >
                  <RefreshCcw />
                  {t('codex.actions.refresh')}
                </Button>
              </div>
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                {localizedServices.map((service) => (
                  <div
                    key={service.id}
                    data-testid={`service-health-${service.id}`}
                    className="rounded-xl border border-[var(--hud-border-soft)] bg-[var(--hud-panel-alt)] p-3"
                  >
                    <div className="text-sm font-semibold">{service.label}</div>
                    <div className="text-muted-foreground mt-1 text-xs">{service.stateLabel}</div>
                    <div className="mt-2 text-xs break-words text-[var(--hud-text-subtle)]">
                      {service.description}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </details>
        </div>
        {!accountsQuery.isError && accounts.length > 0 && (
          <ResetSchedule accounts={accounts} now={now} />
        )}
      </div>
    </div>
  );
}

function ActiveAccountSurface({
  account,
  locale,
  live,
  now,
}: {
  now: number;
  account: CodexAccountRecord;
  locale: string;
  live: boolean;
}) {
  const { t } = useTranslation();
  const identity = accountIdentity(account);
  const refreshedAt = getLatestAccountRefreshTime(account);
  const isStale =
    isQuotaStale(refreshedAt, now) || readCodexQuota(account.snapshot, now).state === 'stale';
  return (
    <section
      className="flight"
      data-testid="dashboard-active-account"
      aria-label={t('dashboard.activeAccounts.kicker')}
    >
      <svg
        className="flight-lines"
        viewBox="0 0 650 200"
        preserveAspectRatio="none"
        aria-hidden
        fill="none"
        stroke="currentColor"
      >
        {Array.from({ length: 22 }, (_, i) => (
          <path
            key={i}
            d={`M-10 ${125 + i * 5} C260 ${263 + i * 2} 335 ${168 - i * 7} 447 ${113 + i * 3} S570 ${65 + i * 4} 670 ${14 + i * 7}`}
          />
        ))}
      </svg>
      <div className="relative min-w-0">
        <div className="flex flex-wrap items-center gap-2 text-xs font-semibold">
          <span
            className={
              live
                ? 'motion-pulse size-2 rounded-full bg-teal-300'
                : 'size-2 rounded-full bg-slate-400'
            }
          />
          {live ? t('codex.health.liveVerified') : t('codex.health.lastKnown')}
          {account.snapshot?.session.planType && (
            <span className="ml-1 rounded-md bg-white/15 px-2 py-0.5 capitalize">
              {account.snapshot.session.planType}
            </span>
          )}
        </div>
        <h2 className="my-1 truncate font-extrabold" title={identity}>
          {identity}
        </h2>
        {account.email !== identity && (
          <p className="truncate text-sm text-slate-200" title={account.email || undefined}>
            {account.email || maskCodexAccountId(account.accountId)}
          </p>
        )}
        <div className="mt-5 flex flex-wrap items-center gap-x-4 gap-y-1">
          <CodexResetCount account={account} now={now} />
          <p
            className={`flex items-center gap-1.5 text-xs ${isStale ? 'text-amber-200' : 'text-slate-200'}`}
            data-testid="dashboard-account-freshness"
            role="status"
          >
            <Clock3 className="size-3.5 shrink-0" />
            {isStale
              ? t('dashboard.activeAccounts.stale', { date: formatDate(refreshedAt, locale) })
              : t('dashboard.activeAccounts.lastRefreshed', {
                  date: formatDate(refreshedAt, locale),
                })}
          </p>
        </div>
      </div>
      <div className="dashboard-quota" aria-label={t('codex.columns.quota')} role="group">
        <CodexQuotaMeters account={account} now={now} large />
      </div>
    </section>
  );
}

function StatePanel({
  tone,
  title,
  description,
  action,
}: {
  tone: 'danger' | 'warning' | 'info';
  title: string;
  description: string;
  action: React.ReactNode;
}) {
  const toneClass =
    tone === 'danger'
      ? 'border-[var(--hud-danger-soft-border)] bg-[var(--hud-danger-soft-bg)]'
      : tone === 'warning'
        ? 'border-[var(--hud-warning-soft-border)] bg-[var(--hud-warning-soft-bg)]'
        : 'border-[var(--hud-info-soft-border)] bg-[var(--hud-info-soft-bg)]';
  return (
    <section
      className={`flex min-h-[228px] flex-col justify-center rounded-[22px] border p-7 ${toneClass}`}
    >
      <h2 className="text-xl font-semibold">{title}</h2>
      <p className="text-muted-foreground mt-2 max-w-xl text-sm leading-6">{description}</p>
      <div className="mt-5">{action}</div>
    </section>
  );
}

function formatDate(value: number | string | null | undefined, locale: string): string {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? '—'
    : new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(date);
}
