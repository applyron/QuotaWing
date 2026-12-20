import type { QuotaReading } from '../codex/codexQuota';

const labels = {
  tr: {
    weekly: 'Haftalık',
    generic: 'Kota',
    missing: 'Veri yok',
    stale: 'Güncel değil',
    exhausted: 'Tükendi',
    reset: 'Yenilenme',
  },
  en: {
    weekly: 'Weekly',
    generic: 'Quota',
    missing: 'No data',
    stale: 'Outdated',
    exhausted: 'Exhausted',
    reset: 'Resets',
  },
};

export function formatQuota(reading: QuotaReading, language: string) {
  const locale = language.startsWith('tr') ? 'tr' : 'en';
  const text = labels[locale];
  const { minutes, resetsAt, state, remaining } = reading;
  const [unit, divisor] =
    minutes && minutes % 1440 === 0
      ? (['day', 1440] as const)
      : minutes && minutes % 60 === 0
        ? (['hour', 60] as const)
        : (['minute', 1] as const);
  const label =
    reading.kind === 'weekly'
      ? text.weekly
      : minutes
        ? new Intl.NumberFormat(locale, { style: 'unit', unit, unitDisplay: 'long' }).format(
            minutes / divisor,
          )
        : text.generic;
  const value =
    state === 'current'
      ? new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1 }).format(
          remaining! / 100,
        )
      : text[state];
  const shortReset =
    resetsAt === null
      ? null
      : new Intl.DateTimeFormat(locale, {
          day: 'numeric',
          month: 'short',
          hour: '2-digit',
          minute: '2-digit',
          hourCycle: 'h23',
        }).format(resetsAt);
  return { label, value, reset: shortReset ? text.reset + ' · ' + shortReset : null, shortReset };
}
