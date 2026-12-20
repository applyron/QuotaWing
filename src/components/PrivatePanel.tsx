import { Eye, ShieldCheck } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { maskedSnapshot, PRIVACY_SHORTCUT, type DesktopSnapshot } from '@/codex/desktopSwitch';
import { Button } from './ui/button';

export function PrivatePanel({ data }: { data: DesktopSnapshot }) {
  const { t } = useTranslation();
  const safe = maskedSnapshot(data);
  const rows = safe.active ? [safe.active, ...safe.rows] : safe.rows;
  return (
    <main
      data-testid="private-panel"
      className="bg-background text-foreground h-screen overflow-auto p-6"
    >
      <div className="operational-panel mx-auto max-w-3xl overflow-hidden">
        <header className="flex flex-wrap items-center justify-between gap-3 bg-[#182339] px-6 py-5 text-white">
          <h1 className="flex items-center gap-2 text-xl font-semibold">
            <ShieldCheck aria-hidden />
            {t('settings.data.private')}
          </h1>
          <Button variant="secondary" onClick={() => void window.electron.privacy(true)}>
            <Eye aria-hidden />
            {t('settings.data.reveal')} <kbd className="text-xs">{PRIVACY_SHORTCUT}</kbd>
          </Button>
        </header>
        <p className="text-muted-foreground bg-[var(--hud-panel-alt)] px-6 py-3 text-sm">
          {t('settings.data.masked')}
        </p>
        <ul className="divide-y divide-[var(--hud-border-soft)]">
          {rows.map((row) => (
            <li
              key={row.id}
              className="flex flex-wrap items-center justify-between gap-3 bg-[#182339] px-6 py-5 text-white"
            >
              <strong>
                {row.name}{' '}
                {row === safe.active && (
                  <span className="text-xs text-slate-200">{t('settings.data.current')}</span>
                )}
              </strong>
              <span className="flex flex-wrap gap-5 text-sm tabular-nums">
                {row.quota.map((q, i) => (
                  <span key={i} className="w-32 text-xs">
                    {q.summary}
                    <span className="meter-track mt-1 block">
                      <span
                        className="meter-fill block"
                        style={{
                          background:
                            q.kind === 'weekly' ? 'var(--quota-week)' : 'var(--quota-short)',
                          transform: `scaleX(${(q.remaining ?? 0) / 100})`,
                        }}
                      />
                    </span>
                  </span>
                ))}
              </span>
            </li>
          ))}
        </ul>
      </div>
    </main>
  );
}
