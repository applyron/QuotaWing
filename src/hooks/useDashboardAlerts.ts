import { useEffect, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useToast } from '@/components/ui/use-toast';
import { accountIdentity, type useCodexAccountOverview } from '@/hooks/useCodexAccountOverview';
import { quotaDecision, readCodexQuota } from '@/codex/codexQuota';
import { normalizeAppLanguage } from '@/utils/language';

const surfacedAlerts = new Set<string>();

type OperationalAlert = {
  id: string;
  severity: 'critical' | 'warning';
  title: string;
  description: string;
  to: '/accounts' | 'services';
};

export function useDashboardAlerts(
  overview: ReturnType<typeof useCodexAccountOverview>,
  hasServiceIssues: boolean,
  hasServiceErrors: boolean,
) {
  const { t, i18n } = useTranslation();
  const { toast } = useToast();
  const locale = normalizeAppLanguage(i18n.language, 'en');
  const {
    activeAccount,
    inactiveAccounts,
    status,
    live,
    now,
    recoveryRequired,
    switchInProgress,
    statusQuery: { isError: statusError },
    accountsQuery: { isError: accountsError },
    serviceHealthQuery: { isError: serviceError },
  } = overview;
  const alerts = useMemo(() => {
    const alerts: OperationalAlert[] = [];
    if (serviceError || hasServiceIssues) {
      const critical = hasServiceErrors || serviceError;
      alerts.push({
        id: 'services',
        severity: critical ? 'critical' : 'warning',
        title: t('dashboard.operationalAlerts.items.service.title'),
        description: serviceError
          ? t('dashboard.health.unavailable')
          : t('dashboard.operationalAlerts.items.service.description'),
        to: 'services',
      });
    }

    if (status?.pendingRuntimeApply) {
      alerts.push({
        id: 'pending-activation',
        severity: 'warning',
        title: t('dashboard.operationalAlerts.items.pendingActivation.title'),
        description: t('dashboard.operationalAlerts.items.pendingActivation.description'),
        to: '/accounts',
      });
    } else if (
      statusError ||
      status?.installation?.available === false ||
      status?.hasRuntimeMismatch ||
      status?.requiresRuntimeSelection ||
      status?.session.state === 'unavailable' ||
      (!activeAccount &&
        status?.session.state === 'requires_login' &&
        inactiveAccounts.length > 0) ||
      (status?.liveAccountIdentityKey &&
        !status.fromCache &&
        status.session.state === 'ready' &&
        !live &&
        !recoveryRequired &&
        !switchInProgress &&
        (activeAccount || inactiveAccounts.length > 0))
    ) {
      alerts.push({
        id: 'session',
        severity: 'warning',
        title: t('dashboard.operationalAlerts.items.session.title'),
        description: t('dashboard.operationalAlerts.items.session.description'),
        to: '/accounts',
      });
    }

    if (!accountsError) {
      const login: string[] = [];
      const exhausted: string[] = [];
      const limited: string[] = [];
      const ordered = activeAccount ? [activeAccount, ...inactiveAccounts] : inactiveAccounts;
      for (const account of ordered) {
        const identity = accountIdentity(account);
        if (
          account.snapshot?.session.state === 'requires_login' ||
          (account.isActive && status?.session.state === 'requires_login')
        ) {
          login.push(identity);
          continue;
        }
        const quota = readCodexQuota(account.snapshot, now);
        if (account.isActive) {
          const decision = quotaDecision(account.snapshot, now);
          const five = decision.critical && decision.window === 'fiveHours';
          const weekly = decision.weeklyRisk || (decision.critical && decision.window === 'weekly');
          if (five || weekly) {
            if (five)
              alerts.push({
                id: 'five-hour-risk',
                severity: 'warning',
                title: t('dashboard.operationalAlerts.items.fiveHourRisk'),
                description: t('dashboard.operationalAlerts.items.quotaRiskHint', { identity }),
                to: '/accounts',
              });
            if (weekly)
              alerts.push({
                id: 'weekly-risk',
                severity: 'warning',
                title: t('dashboard.operationalAlerts.items.weeklyRisk'),
                description: t('dashboard.operationalAlerts.items.quotaRiskHint', { identity }),
                to: '/accounts',
              });
            continue;
          }
        }
        if (quota.state === 'exhausted') exhausted.push(identity);
        else if (quota.limited) limited.push(identity);
        else if (account.isActive && (quota.state === 'missing' || quota.state === 'stale')) {
          alerts.push({
            id: 'quota-missing',
            severity: 'warning',
            title: t('dashboard.operationalAlerts.items.quotaUnknown.title'),
            description: t('dashboard.operationalAlerts.items.quotaUnknown.description'),
            to: '/accounts',
          });
        }
      }
      const names = (values: string[]) => new Intl.ListFormat(locale).format(values);
      if (login.length)
        alerts.push({
          id: 'login',
          severity: 'critical',
          title: t('dashboard.operationalAlerts.items.codexRequiresLogin.title'),
          description: t('dashboard.operationalAlerts.items.codexRequiresLogin.description', {
            identity: names(login),
          }),
          to: '/accounts',
        });
      if (exhausted.length)
        alerts.push({
          id: 'exhausted',
          severity: 'warning',
          title: t('dashboard.operationalAlerts.items.quotaExhausted.title'),
          description: t('dashboard.operationalAlerts.items.quotaExhausted.description', {
            identity: names(exhausted),
          }),
          to: '/accounts',
        });
      if (limited.length)
        alerts.push({
          id: 'limited',
          severity: 'warning',
          title: t('dashboard.operationalAlerts.items.quotaLimited.title'),
          description: t('dashboard.operationalAlerts.items.quotaLimited.description', {
            identity: names(limited),
          }),
          to: '/accounts',
        });
    }

    return alerts;
  }, [
    activeAccount,
    inactiveAccounts,
    status,
    live,
    now,
    recoveryRequired,
    switchInProgress,
    statusError,
    accountsError,
    serviceError,
    hasServiceIssues,
    hasServiceErrors,
    locale,
    t,
  ]);
  useEffect(() => {
    const activeCriticalAlertIds = new Set(
      alerts.filter((alert) => alert.severity === 'critical').map((alert) => alert.id),
    );
    surfacedAlerts.forEach((id) => {
      if (!activeCriticalAlertIds.has(id)) {
        surfacedAlerts.delete(id);
      }
    });
    alerts.forEach((alert) => {
      if (alert.id !== 'login' && alert.severity === 'critical' && !surfacedAlerts.has(alert.id)) {
        surfacedAlerts.add(alert.id);
        toast({ title: alert.title, description: alert.description, variant: 'destructive' });
      }
    });
  }, [alerts, toast]);

  return alerts;
}
