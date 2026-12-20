import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Shield, FolderOpen, Download, Upload, Clock3 } from 'lucide-react';
import { ipc } from '@/ipc/manager';
import { useCodexAccounts, CODEX_QUERY_KEYS } from '@/hooks/useCodex';
import { accountIdentity } from '@/hooks/useCodexAccountOverview';
import { PRIVACY_SHORTCUT } from '@/codex/desktopSwitch';
import {
  backupPassword,
  historyDays,
  type BackupResult,
  type BackupAction,
  type HistoryAction,
} from '@/types/protection';
import { Input } from '../ui/input';
import { Button } from '../ui/button';

const selectStyle = 'bg-background h-9 max-w-full rounded-md border px-3 text-sm';
function Group({
  title,
  hint,
  children,
}: {
  title: string;
  hint: string;
  children: React.ReactNode;
}) {
  return (
    <section className="operational-panel space-y-4 p-5">
      <header>
        <h2 className="text-base font-semibold">{title}</h2>
        <p className="text-muted-foreground mt-1 text-sm leading-5">{hint}</p>
      </header>
      {children}
    </section>
  );
}
function Backups() {
  const { t, i18n } = useTranslation();
  const client = useQueryClient();
  const key = ['system', 'backup'];
  const { data, isError } = useQuery({
    queryKey: key,
    queryFn: () => ipc.client.system.backup({ type: 'read' }),
    refetchInterval: 60000,
  });
  const [mode, setMode] = useState<'export' | 'preview' | 'schedule'>();
  const [running, setRunning] = useState(false);
  const [message, setMessage] = useState('');
  const [preview, setPreview] = useState<BackupResult['preview']>();
  const form = useRef<HTMLFormElement>(null);
  useEffect(
    () => () => {
      void ipc.client.system.backup({ type: 'cancel' }).catch(() => {});
    },
    [],
  );
  useEffect(() => {
    if (!preview) return;
    const timeout = setTimeout(() => {
      setPreview(undefined);
      setMessage(t('settings.data.expired'));
    }, 120000);
    return () => clearTimeout(timeout);
  }, [preview, t]);
  const run = async (action: BackupAction) => {
    setMessage('');
    setRunning(true);
    setPreview(undefined);
    form.current?.reset();
    setMode(undefined);
    try {
      const result = await ipc.client.system.backup(action);
      if (result.state === 'ok') {
        if (result.preview) setPreview(result.preview);
        else if (action.type === 'restore') {
          await client.invalidateQueries({ queryKey: CODEX_QUERY_KEYS.codexAccounts });
          setMessage(t('settings.data.restored', { count: result.count }));
        } else if (result.count) setMessage(t('settings.data.exported', { count: result.count }));
        else if (action.type === 'disable') setMessage(t('settings.data.stopped'));
      } else if (result.state !== 'cancelled') setMessage(t(`settings.data.${result.state}`));
      void client.invalidateQueries({ queryKey: key });
    } catch {
      setMessage(t('settings.data.failed'));
    } finally {
      setRunning(false);
    }
  };
  const date = (n: number) => new Date(n).toLocaleString(i18n.language);
  const names = {
    export: t('settings.data.export'),
    preview: t('settings.data.preview'),
    schedule: t('settings.data.schedule'),
  };
  return (
    <Group title={t('settings.data.backups')} hint={t('settings.data.scope')}>
      <div className="flex flex-wrap items-center gap-3">
        <Clock3 className="size-4" aria-hidden />
        <span className="text-sm">
          {data?.every
            ? t('settings.data.running', {
                period: t(data.every === 1 ? 'settings.data.daily' : 'settings.data.weekly'),
                count: data.keep,
                date: data.last ? date(data.last) : '—',
              })
            : t('settings.data.off')}
        </span>
        {!!data?.every && (
          <Button
            variant="ghost"
            size="sm"
            disabled={running}
            onClick={() => void run({ type: 'disable' })}
          >
            {t('settings.data.stop')}
          </Button>
        )}
        <Button
          size="sm"
          variant="outline"
          disabled={running}
          onClick={() => void run({ type: 'folder' })}
        >
          <FolderOpen aria-hidden />
          {t('settings.data.folder')}
        </Button>
      </div>
      {(isError || data?.failed || data?.state === 'failed') && (
        <p role="alert">{t('settings.data.failed')}</p>
      )}
      {!preview && !mode && (
        <div className="flex flex-wrap gap-2">
          {(['export', 'preview', 'schedule'] as const).map((name) => (
            <Button
              key={name}
              variant={name === 'export' ? 'default' : 'outline'}
              disabled={running}
              onClick={() => {
                setMode(name);
                setMessage('');
              }}
            >
              {name === 'preview' ? (
                <Upload aria-hidden />
              ) : name === 'export' ? (
                <Download aria-hidden />
              ) : (
                <Clock3 aria-hidden />
              )}
              {names[name]}
            </Button>
          ))}
        </div>
      )}
      {mode && (
        <form
          ref={form}
          className="space-y-3 border-t pt-4 text-sm"
          onSubmit={(event) => {
            event.preventDefault();
            const values = new FormData(event.currentTarget);
            const password = String(values.get('password'));
            if (
              !backupPassword.safeParse(password).success ||
              (mode !== 'preview' && password !== values.get('repeat'))
            ) {
              setMessage(t('settings.data.mismatch'));
              return;
            }
            void run(
              mode === 'schedule'
                ? {
                    type: mode,
                    every: values.get('every') === '1' ? 1 : 7,
                    keep: Number(values.get('keep')),
                    password,
                  }
                : { type: mode, password },
            );
          }}
        >
          <p>{t('settings.data.key')}</p>
          {mode === 'schedule' && (
            <>
              <p>{t('settings.data.scheduleInfo')}</p>
              <div className="flex flex-wrap gap-4">
                <label className="flex items-center gap-2">
                  {t('settings.data.frequency')}
                  <select name="every" className={selectStyle} defaultValue={data?.every || 1}>
                    <option value="1">{t('settings.data.daily')}</option>
                    <option value="7">{t('settings.data.weekly')}</option>
                  </select>
                </label>
                <label className="flex items-center gap-2">
                  {t('settings.data.keep')}
                  <Input
                    className="w-20"
                    name="keep"
                    type="number"
                    min={1}
                    max={30}
                    required
                    defaultValue={data?.keep ?? 7}
                  />
                </label>
              </div>
            </>
          )}
          <div className="grid gap-3 sm:grid-cols-2">
            {(mode === 'preview' ? ['password'] : ['password', 'repeat']).map((name) => (
              <label key={name} className="space-y-1">
                <span>
                  {name === 'password' ? t('settings.data.password') : t('settings.data.repeat')}
                </span>
                <Input
                  type="password"
                  required
                  minLength={12}
                  maxLength={256}
                  name={name}
                  autoComplete="off"
                />
              </label>
            ))}
          </div>
          <div className="flex gap-2">
            <Button type="submit">{names[mode]}</Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setMode(undefined);
                setMessage('');
              }}
            >
              {t('settings.data.cancel')}
            </Button>
          </div>
        </form>
      )}
      {preview && (
        <div className="space-y-3 border-t pt-3 text-sm">
          <p>
            {t('settings.data.summary', {
              date: date(preview.created),
              count: preview.total,
              add: preview.additions,
              skip: preview.total - preview.additions,
            })}
          </p>
          {preview.names.length > 0 && (
            <ul className="max-h-32 list-disc overflow-auto pl-5">
              {preview.names.map((name, index) => (
                <li className="break-all" key={index}>
                  {name}
                </li>
              ))}
            </ul>
          )}
          <p>{t('settings.data.merge')}</p>
          <div className="flex flex-wrap gap-2">
            <Button
              disabled={!preview.additions}
              onClick={() => void run({ type: 'restore', ticket: preview.ticket })}
            >
              {t('settings.data.restore')}
            </Button>
            <Button variant="outline" onClick={() => void run({ type: 'cancel' })}>
              {t('settings.data.cancel')}
            </Button>
          </div>
        </div>
      )}
      {(running || message) && (
        <p role="status" className="text-sm">
          {running ? t('settings.data.busy') : message}
        </p>
      )}
    </Group>
  );
}
function History() {
  const { t, i18n } = useTranslation();
  const accounts = useCodexAccounts().data ?? [];
  const [chosen, choose] = useState('');
  const id =
    accounts.find((a) => a.id === chosen)?.id ??
    accounts.find((a) => a.isActive)?.id ??
    accounts[0]?.id;
  const client = useQueryClient();
  const [confirm, setConfirm] = useState<'clear' | 'disable'>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const { data, isError } = useQuery({
    queryKey: ['history', id],
    queryFn: () => ipc.client.system.history({ type: 'read', id }),
    refetchInterval: (q) => (q.state.data?.days ? 30000 : false),
    gcTime: 0,
  });
  const update = async (action: HistoryAction) => {
    setConfirm(undefined);
    setBusy(true);
    setError(false);
    try {
      await ipc.client.system.history(action);
      await client.invalidateQueries({ queryKey: ['history'] });
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Group title={t('settings.data.history')} hint={t('settings.data.historyInfo')}>
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <label className="flex items-center gap-2">
          {t('settings.data.retain')}
          <select
            disabled={busy || !data}
            className={selectStyle}
            value={data?.days ?? 0}
            onChange={(e) => {
              const days = historyDays.parse(Number(e.target.value));
              if (!days) setConfirm('disable');
              else void update({ type: 'set', days });
            }}
          >
            <option value={0}>{t('settings.data.disabled')}</option>
            {[7, 30, 90].map((n) => (
              <option key={n} value={n}>
                {t('settings.data.days', { count: n })}
              </option>
            ))}
          </select>
        </label>
        {!!data?.days && (
          <>
            <select
              className={selectStyle}
              aria-label={t('settings.data.account')}
              value={id ?? ''}
              onChange={(e) => choose(e.target.value)}
            >
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {accountIdentity(a)}
                </option>
              ))}
            </select>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => setConfirm('clear')}>
              {t('settings.data.clear')}
            </Button>
          </>
        )}
      </div>
      {confirm && (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-sm">
          {confirm === 'disable' ? t('settings.data.confirmStop') : t('settings.data.confirmClear')}
          <Button
            size="sm"
            variant="destructive"
            onClick={() =>
              void update(confirm === 'disable' ? { type: 'set', days: 0 } : { type: 'clear' })
            }
          >
            {t('settings.data.erase')}
          </Button>
          <Button size="sm" variant="outline" onClick={() => setConfirm(undefined)}>
            {t('settings.data.cancel')}
          </Button>
        </div>
      )}
      {(error || isError) && <p role="alert">{t('settings.data.unavailable')}</p>}
      {!!data?.days &&
        (data.rows.length ? (
          <div className="space-y-3">
            {data.rows.map((row) => (
              <div key={row.minutes} className="border-t pt-3 text-sm">
                <h3 className="mb-2 font-semibold">
                  {row.minutes === 300 ? t('settings.data.short') : t('settings.data.long')}
                </h3>
                <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  {[
                    [t('settings.data.day'), row.day + ' ' + t('settings.data.points')],
                    [t('settings.data.week'), row.week + ' ' + t('settings.data.points')],
                    [t('settings.data.renew'), row.renewals],
                    [
                      t('settings.data.peak'),
                      row.peak === null ? '—' : String(row.peak).padStart(2, '0') + ':00',
                    ],
                  ].map(([label, v]) => (
                    <div key={label}>
                      <dt className="text-muted-foreground text-xs">{label}</dt>
                      <dd className="text-lg font-medium tabular-nums">{v}</dd>
                    </div>
                  ))}
                </dl>
                <details className="mt-3">
                  <summary className="cursor-pointer font-medium">
                    {t('settings.data.dailyLog')}
                  </summary>
                  <div className="mt-2 max-h-60 overflow-auto">
                    <table className="w-full text-left text-xs tabular-nums">
                      <thead>
                        <tr>
                          {[
                            t('settings.data.date'),
                            t('settings.data.drop'),
                            t('settings.data.renew'),
                            t('settings.data.peak'),
                          ].map((label) => (
                            <th scope="col" key={label} className="py-2">
                              {label}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {row.daily.map((day) => (
                          <tr key={day.date} className="border-t">
                            <th scope="row" className="py-2 font-normal">
                              {new Date(day.date + 'T12:00:00').toLocaleDateString(i18n.language)}
                            </th>
                            <td>
                              {day.drop} {t('settings.data.points')}
                            </td>
                            <td>{day.renewals}</td>
                            <td>
                              {day.peak === null ? '—' : String(day.peak).padStart(2, '0') + ':00'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </details>
                {row.estimate && (
                  <p className="mt-2">
                    {t('settings.data.estimate', {
                      time: new Date(row.estimate).toLocaleString(i18n.language),
                    })}
                  </p>
                )}
              </div>
            ))}
          </div>
        ) : (
          <p role="status" className="text-muted-foreground text-sm">
            {t('settings.data.waiting')}
          </p>
        ))}
    </Group>
  );
}
export function DataSettings() {
  const { t } = useTranslation();
  return (
    <div className="space-y-4" data-testid="data-settings">
      <Group title={t('settings.data.private')} hint={t('settings.data.masked')}>
        <Button variant="outline" onClick={() => void window.electron.privacy(true)}>
          <Shield aria-hidden />
          {t('settings.data.hide')} <kbd className="text-xs">{PRIVACY_SHORTCUT}</kbd>
        </Button>
      </Group>
      <Backups />
      <History />
    </div>
  );
}
