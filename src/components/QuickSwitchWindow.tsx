import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ArrowRightLeft, ChevronRight, Search, RefreshCw, X } from 'lucide-react';
import { getTrayTexts } from '@/ipc/tray/i18n';
import { availableTarget, type PickerView, type DesktopRow } from '@/codex/desktopSwitch';
import { Button } from './ui/button';

const bridge = window.quickSwitch!;
const cancel = () => bridge.send({ kind: 'cancel' });
const accounts = () => bridge.send({ kind: 'accounts' });

function Quota({ row, full = false }: { row: DesktopRow; full?: boolean }) {
  return (
    <span
      className={
        full
          ? 'quick-quota grid auto-cols-fr grid-flow-col gap-4 text-xs'
          : 'text-muted-foreground flex flex-wrap gap-x-5 gap-y-1 text-xs tabular-nums'
      }
    >
      {row.quota.map(({ summary, reset, remaining, kind }, index) => (
        <span key={index}>
          {summary}
          {full && (
            <span className="meter-track my-1.5 block">
              <span
                className="meter-fill block"
                style={{
                  background: kind === 'weekly' ? 'var(--quota-week)' : 'var(--quota-short)',
                  transform: `scaleX(${(remaining ?? 0) / 100})`,
                }}
              />
            </span>
          )}
          {full && reset && <span className="mt-1 block">{reset}</span>}
        </span>
      ))}
    </span>
  );
}

function Picker({ view }: { view: PickerView }) {
  const { snapshot: s, working, failed } = view;
  const t = getTrayTexts(s.language);
  const [id, select] = useState(view.target);
  const [query, setQuery] = useState('');
  const needle = query.trim().toLocaleLowerCase(s.language);
  const matches = s.rows.filter((item) =>
    (item.name + ' ' + item.detail).toLocaleLowerCase(s.language).includes(needle),
  );
  const row = s.rows.find((item) => item.id === id);
  const list = useRef<HTMLDivElement>(null);
  const confirm = useRef<HTMLButtonElement>(null);
  const fallback = useRef<HTMLButtonElement>(null);
  const notice = failed
    ? t.failed
    : s.state === 'recovery'
      ? t.recovery
      : working
        ? t.busy
        : s.state !== 'ready'
          ? t[s.state]
          : id && !availableTarget(s, id)
            ? t.blocked
            : !s.rows.length
              ? t.empty
              : null;
  useLayoutEffect(() => {
    document.documentElement.lang = s.language;
    document.documentElement.classList.toggle('dark', s.dark);
    document.title = t.quick;
  }, [s.language, s.dark, t.quick]);
  useLayoutEffect(() => {
    const first = list.current?.querySelector<HTMLButtonElement>('button:enabled');
    (confirm.current ?? first ?? fallback.current)?.focus();
  }, [id, notice]);
  useEffect(() => {
    function key(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault();
        cancel();
        return;
      }
      if (event.target instanceof HTMLInputElement && !['ArrowDown', 'ArrowUp'].includes(event.key))
        return;
      if ((event.key === 'Enter' || event.key === ' ') && event.repeat) {
        event.preventDefault();
        return;
      }
      if (!list.current || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
      const buttons = Array.from(
        list.current.querySelectorAll('button:enabled'),
      ) as HTMLButtonElement[];
      if (!buttons.length) return;
      event.preventDefault();
      const current = buttons.findIndex((button) => button === document.activeElement);
      const index =
        event.key === 'Home'
          ? 0
          : event.key === 'End'
            ? buttons.length - 1
            : current < 0
              ? event.key === 'ArrowDown'
                ? 0
                : buttons.length - 1
              : current + (event.key === 'ArrowDown' ? 1 : -1);
      buttons[(index + buttons.length) % buttons.length].focus();
    }
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);
  return (
    <main className="quick-panel bg-card flex h-full flex-col border">
      <header className="flex items-center border-b pr-3">
        <h1 className="draglayer flex flex-1 items-center gap-2 px-5 py-4 font-semibold">
          <ArrowRightLeft size={17} />
          {t.quick}
        </h1>
        {!row && (
          <Button
            variant="ghost"
            size="icon"
            aria-label={t.refreshAll}
            title={t.refreshAll}
            disabled={working || !s.refreshAllowed}
            onClick={() => bridge.send({ kind: 'refresh' })}
          >
            <RefreshCw className={working ? 'animate-spin' : ''} />
          </Button>
        )}
        <Button
          aria-label={t.cancel}
          variant="ghost"
          size="icon"
          disabled={working}
          onClick={cancel}
        >
          <X />
        </Button>
      </header>
      <div className="quick-current bg-[#182339] px-5 py-3 text-sm text-white">
        <div className="text-xs text-slate-200">{s.live ? t.current : t.last}</div>
        <div className="mt-0.5 mb-2 truncate text-base font-bold" title={s.active?.name}>
          {s.active?.name ?? t.no_session}
        </div>
        {s.active && <Quota row={s.active} full />}
        {view.waiting > 0 && (
          <p className="mt-2 text-xs font-semibold text-amber-200">
            {t.decisions} · {view.waiting}
          </p>
        )}
        {view.refreshFailed && (
          <p role="alert" className="mt-2 text-xs text-rose-200">
            {t.refreshFailed}
          </p>
        )}
      </div>
      {!notice && !row && (
        <label className="text-muted-foreground focus-within:text-primary flex items-center gap-2 border-b px-4 py-2.5">
          <Search size={16} />
          <input
            type="search"
            className="text-foreground min-w-0 flex-1 text-sm outline-none"
            aria-label={t.search}
            placeholder={t.search}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
      )}
      <section className="min-h-0 flex-1 overflow-y-auto px-3 pb-2">
        {notice ? (
          <p role="status" className="px-2 py-6 text-sm">
            {notice}
          </p>
        ) : row ? (
          <div className="space-y-3 border-t px-2 py-4">
            <h2 className="font-semibold">{t.confirm}</h2>
            <div className="text-sm font-medium wrap-anywhere">
              {row.name}
              <div className="text-muted-foreground text-xs">{row.detail}</div>
            </div>
            {row.id === s.recommended && (
              <p className="text-muted-foreground text-xs">{s.recommendationReason}</p>
            )}
            <Quota row={row} full />
          </div>
        ) : (
          <div ref={list} className="grid gap-1 pt-2" aria-label={t.select}>
            {matches.length === 0 && (
              <p role="status" className="text-muted-foreground py-4 text-center text-sm">
                {t.noResults}
              </p>
            )}
            {matches.map((item) => (
              <button
                key={item.id}
                disabled={item.health !== 'ready'}
                onClick={() => select(item.id)}
                className="hover:bg-accent focus:bg-accent focus:ring-ring flex items-center gap-2 rounded-md px-2 py-2 text-left outline-none focus:ring-2 focus:ring-inset disabled:cursor-default disabled:opacity-70"
              >
                <span className="grid min-w-0 flex-1 gap-1">
                  <span className="truncate text-sm font-medium" title={item.name}>
                    {item.name}
                  </span>
                  {item.detail && (
                    <span className="text-muted-foreground truncate text-xs" title={item.detail}>
                      {item.detail}
                    </span>
                  )}
                  <Quota row={item} />
                  {item.id === s.recommended && (
                    <span className="text-muted-foreground text-xs">{s.recommendationReason}</span>
                  )}
                </span>
                {item.id === s.recommended && (
                  <span className="text-accent-foreground text-xs font-semibold">
                    {t.recommended}
                  </span>
                )}
                {item.health === 'ready' ? (
                  <ChevronRight size={16} />
                ) : (
                  <span className="text-xs">{t[item.health]}</span>
                )}
              </button>
            ))}
          </div>
        )}
      </section>
      <footer className="flex items-center justify-between gap-2 border-t p-3">
        <Button size="sm" variant="ghost" ref={fallback} onClick={accounts}>
          {t.accounts}
        </Button>
        {row && !notice ? (
          <div className="flex gap-2">
            <Button size="sm" variant="outline" onClick={cancel}>
              {t.cancel}
            </Button>
            <Button
              size="sm"
              ref={confirm}
              onClick={() => bridge.send({ kind: 'activate', id: row.id })}
            >
              {t.activate}
            </Button>
          </div>
        ) : notice ? (
          <Button size="sm" variant="outline" disabled={working} onClick={cancel}>
            {t.cancel}
          </Button>
        ) : (
          <span className="text-muted-foreground pr-2 text-xs">{t.keys}</span>
        )}
      </footer>
    </main>
  );
}

function QuickSwitchWindow() {
  const [view, setView] = useState<PickerView>();
  useEffect(() => bridge.listen(setView), []);
  return view ? <Picker view={view} /> : null;
}
createRoot(document.getElementById('app')!).render(<QuickSwitchWindow />);
