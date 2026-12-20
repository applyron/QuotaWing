import { CalendarClock } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { readCodexQuota } from '@/codex/codexQuota';
import type { CodexAccountRecord } from '@/codex/types';
import { formatQuota } from '@/localization/quota';

export function CodexQuotaMeters({
  account,
  now,
  compact = false,
  large = false,
}: {
  account: CodexAccountRecord;
  now: number;
  compact?: boolean;
  large?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const { windows } = readCodexQuota(account.snapshot, now);
  return windows.map((reading, index) => {
    const { label, value, reset, shortReset } = formatQuota(reading, i18n.language);
    const low = reading.remaining !== null && reading.remaining <= 10;
    const color =
      reading.state === 'exhausted'
        ? 'var(--hud-danger)'
        : low
          ? 'var(--hud-warning)'
          : reading.kind === 'weekly'
            ? 'var(--quota-week)'
            : 'var(--quota-short)';
    if (large)
      return (
        <div className="dial" key={index} data-quota-state={reading.state}>
          <div className="dial-face">
            <svg aria-hidden viewBox="0 0 150 132" fill="none">
              <path
                d="M24 121 A65 65 0 1 1 126 121"
                stroke="#465166"
                strokeWidth="10"
                strokeLinecap="round"
              />
              {!!reading.remaining && (
                <path
                  d="M24 121 A65 65 0 1 1 126 121"
                  stroke={low ? '#ffb553' : reading.kind === 'weekly' ? '#63dfc9' : '#ff885f'}
                  strokeWidth="10"
                  strokeLinecap="round"
                  pathLength="100"
                  strokeDasharray="100"
                  strokeDashoffset={100 - reading.remaining}
                />
              )}
              <path
                d="M33 114 A54 54 0 1 1 117 114"
                stroke="#a3aec0"
                pathLength="100"
                strokeDasharray=".4 3.6"
                strokeWidth="3"
              />
            </svg>
            <div>
              <strong key={value} data-long={value.length > 4}>
                {value}
              </strong>
              <span>{label}</span>
              {reading.state === 'current' && (
                <span className="dial-caption">{t('dashboard.remaining')}</span>
              )}
            </div>
          </div>
          {reset && (
            <div className="dial-date">
              <CalendarClock size={14} aria-hidden />
              {reset}
            </div>
          )}
        </div>
      );
    return (
      <div
        key={index}
        data-quota-state={reading.state}
        className={compact ? 'meter-small min-w-0' : 'min-w-0'}
        title={compact ? (reset ?? undefined) : undefined}
      >
        <div className="mb-1.5 flex flex-wrap items-baseline justify-between gap-x-1 text-xs">
          <span className="text-muted-foreground">{label}</span>
          <span
            data-value=""
            className="font-semibold tabular-nums"
            style={{ color: low ? color : undefined }}
          >
            {value}
          </span>
        </div>
        <div className="meter-track" aria-hidden>
          <div
            className="meter-fill"
            style={{
              transform: `scaleX(${(reading.remaining ?? 0) / 100})`,
              backgroundColor: color,
            }}
          />
        </div>
        {reset && (
          <div
            className={
              compact && reading.minutes
                ? 'compact-date text-muted-foreground'
                : 'text-muted-foreground mt-2 text-xs tabular-nums'
            }
          >
            {compact && reading.minutes ? shortReset : reset}
          </div>
        )}
      </div>
    );
  });
}

export function CodexResetCount({
  account,
  now,
  compact = false,
}: {
  account: CodexAccountRecord;
  now: number;
  compact?: boolean;
}) {
  const { t } = useTranslation();
  const { availableResets } = readCodexQuota(account.snapshot, now);
  return (
    <span
      data-testid="reset-count"
      className="inline-flex flex-wrap items-baseline gap-x-1.5 text-xs"
      title={availableResets === null ? t('codex.unknownResets') : undefined}
    >
      <span className={compact ? 'reset-label' : 'text-muted-foreground'}>
        {t('codex.columns.resets')}
      </span>
      <strong className={`text-foreground text-sm tabular-nums`}>
        {availableResets ?? (
          <>
            <span aria-hidden>—</span>
            <span className="sr-only">{t('codex.unknownResets')}</span>
          </>
        )}
      </strong>
    </span>
  );
}
