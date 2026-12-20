import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CalendarClock } from 'lucide-react';
import { accountIdentity } from '@/hooks/useCodexAccountOverview';
import { readCodexQuota } from '@/codex/codexQuota';
import type { CodexAccountRecord } from '@/codex/types';
import { formatQuota } from '@/localization/quota';

export function ResetSchedule({ accounts, now }: { accounts: CodexAccountRecord[]; now: number }) {
  const { t, i18n } = useTranslation();
  const [filter, setFilter] = useState<'all' | 'short' | 'weekly'>('all');
  const filters = {
    all: t('dashboard.schedule.all'),
    short: t('dashboard.schedule.short'),
    weekly: t('dashboard.schedule.weekly'),
  };
  const events = accounts
    .flatMap((account) =>
      readCodexQuota(account.snapshot, now).windows.flatMap((reading) =>
        reading.resetsAt &&
        reading.resetsAt > now &&
        reading.remaining !== null &&
        (filter === 'all' || reading.kind === (filter === 'short' ? 'fiveHours' : 'weekly'))
          ? [{ account, reading, at: reading.resetsAt }]
          : [],
      ),
    )
    .sort((a, b) => a.at - b.at)
    .slice(0, 5);
  return (
    <section className="operational-panel min-w-0 px-5 py-4" data-testid="reset-schedule">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3">
        <h2 className="flex items-center gap-2 text-base font-bold">
          <CalendarClock size={17} />
          {t('dashboard.schedule.title')}
        </h2>
        <div className="bg-muted flex rounded-lg p-0.5">
          {(['all', 'short', 'weekly'] as const).map((key) => (
            <button
              key={key}
              aria-pressed={filter === key}
              className="aria-pressed:bg-card text-muted-foreground aria-pressed:text-foreground rounded-md px-2 py-1 text-xs aria-pressed:font-semibold aria-pressed:shadow-xs"
              onClick={() => setFilter(key)}
            >
              {filters[key]}
            </button>
          ))}
        </div>
      </div>
      <ol>
        {events.map(({ at, account, reading }, index) => {
          const { label, value, shortReset } = formatQuota(reading, i18n.language);
          return (
            <li key={index} className="flex items-center gap-3 border-t py-3 text-xs last:pb-1">
              <time
                className="text-muted-foreground w-24 shrink-0"
                dateTime={new Date(at).toISOString()}
              >
                {shortReset}
              </time>
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-semibold" title={accountIdentity(account)}>
                  {accountIdentity(account)}
                </div>
                <span className="text-muted-foreground">{label}</span>
              </div>
              <div className="w-16 text-right font-semibold" title={t('codex.columns.quota')}>
                {value}
                <div className="meter-track mt-1 h-1" aria-hidden>
                  <div
                    className="meter-fill"
                    style={{
                      background:
                        reading.kind === 'weekly' ? 'var(--quota-week)' : 'var(--quota-short)',
                      transform: `scaleX(${(reading.remaining ?? 0) / 100})`,
                    }}
                  />
                </div>
              </div>
            </li>
          );
        })}
      </ol>
      {!events.length && (
        <p className="text-muted-foreground py-6 text-center text-sm">
          {t('dashboard.schedule.empty')}
        </p>
      )}
    </section>
  );
}
