import { Send } from 'lucide-react';
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { telegramEvents, type TelegramAction, type TelegramPrefs } from '@/types/telegram';
import { ipc } from '@/ipc/manager';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

const key = ['system', 'telegram'];
export function TelegramSettings() {
  const { t } = useTranslation();
  const cache = useQueryClient();
  const { data, isError } = useQuery({
    queryKey: key,
    queryFn: () => ipc.client.system.telegram({ type: 'read' }),
    refetchInterval: (q) => (q.state.data?.enabled ? 2000 : false),
  });
  const [busy, setBusy] = useState(false),
    [failed, setFailed] = useState(false),
    [replace, setReplace] = useState(false),
    [confirm, setConfirm] = useState(false);
  const [copied, setCopied] = useState('');
  const [draft, setDraft] = useState<TelegramPrefs>();
  const send = async (action: TelegramAction) => {
    setBusy(true);
    setFailed(false);
    try {
      await cache.cancelQueries({ queryKey: key });
      const result = await ipc.client.system.telegram(action);
      cache.setQueryData(key, result);
      if (!['vault', 'invalid', 'webhook', 'storage', 'busy', 'network'].includes(result.state)) {
        setDraft(undefined);
        setReplace(false);
        setConfirm(false);
      }
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  if (!data || isError)
    return (
      <p role="status">
        {t(isError ? 'settings.telegram.state.storage' : 'settings.telegram.state.busy')}
      </p>
    );
  const options = draft ?? data.prefs;
  const toggle = (event: TelegramPrefs['events'][number]) => {
    const { events } = options;
    setDraft({
      ...options,
      events: events.includes(event) ? events.filter((v) => v !== event) : [...events, event],
    });
  };
  const showForm = !data.configured || replace;
  return (
    <fieldset data-testid="telegram" disabled={busy} className="min-w-0 space-y-3 py-3 text-sm">
      <p role="status" className="flex items-center gap-2 text-sm font-medium break-words">
        <Send aria-hidden size={16} className="text-primary shrink-0" />
        {data.bot && <strong>@{data.bot} · </strong>}
        {t(`settings.telegram.state.${failed ? 'storage' : data.state}`)}
      </p>
      {showForm && (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            const field = e.currentTarget.elements.namedItem('token') as HTMLInputElement;
            const token = field.value.trim();
            field.value = '';
            void send({ type: 'pair', token });
          }}
        >
          <label className="min-w-44 flex-1">
            {t('settings.telegram.token')}
            <Input
              name="token"
              type="password"
              autoComplete="off"
              spellCheck={false}
              maxLength={128}
              required
              className="mt-1"
            />
          </label>
          <Button type="submit" size="sm">
            {t('settings.telegram.pair')}
          </Button>
          {replace && (
            <Button type="button" variant="outline" size="sm" onClick={() => setReplace(false)}>
              {t('settings.telegram.cancel')}
            </Button>
          )}
        </form>
      )}
      {data.code && (
        <div className="rounded-xl bg-[var(--hud-panel-alt)] p-4">
          <label htmlFor="telegram-code">{t('settings.telegram.code')}</label>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <Input
              id="telegram-code"
              className="w-52 font-mono font-semibold tracking-wider select-text"
              readOnly
              value={data.code}
              onFocus={(e) => e.currentTarget.select()}
            />
            <Button
              size="sm"
              variant="outline"
              type="button"
              onClick={async () => {
                const input = document.getElementById('telegram-code') as HTMLInputElement;
                input.focus();
                input.select();
                try {
                  await navigator.clipboard.writeText(input.value);
                  setCopied(input.value);
                } catch {
                  setCopied('manual');
                }
              }}
            >
              {copied === data.code ? t('settings.telegram.copied') : t('settings.telegram.copy')}
            </Button>
            {copied === 'manual' && <span role="status">{t('settings.telegram.manual')}</span>}
          </div>
        </div>
      )}
      {data.configured && !replace && (
        <div className="flex flex-wrap gap-2">
          {data.enabled && data.paired && (
            <Button size="sm" onClick={() => void send({ type: 'test' })}>
              {t('settings.telegram.test')}
            </Button>
          )}
          <Button
            variant="outline"
            size="sm"
            onClick={() => void send({ type: data.enabled ? 'disconnect' : 'connect' })}
          >
            {t(data.enabled ? 'settings.telegram.disconnect' : 'settings.telegram.connect')}
          </Button>
          <Button variant="outline" size="sm" onClick={() => setReplace(true)}>
            {t('settings.telegram.replace')}
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => (confirm ? void send({ type: 'delete' }) : setConfirm(true))}
          >
            {t(confirm ? 'settings.telegram.confirm' : 'settings.telegram.delete')}
          </Button>
          {confirm && (
            <Button size="sm" variant="outline" onClick={() => setConfirm(false)}>
              {t('settings.telegram.cancel')}
            </Button>
          )}
        </div>
      )}
      {data.paired && (
        <div className="space-y-4 border-t border-[var(--hud-border-soft)] pt-3">
          <p className="text-muted-foreground">{t('settings.telegram.scope')}</p>
          <fieldset className="grid gap-2 sm:grid-cols-2">
            <legend className="mb-2 font-medium">{t('settings.telegram.events')}</legend>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="sm:col-span-2"
              onClick={() => setDraft({ ...options, events: [...telegramEvents] })}
            >
              {t('settings.telegram.all')}
            </Button>
            {telegramEvents.map((e) => (
              <label key={e} className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={options.events.includes(e)}
                  onChange={() => toggle(e)}
                />
                {t(`settings.telegram.event.${e}`)}
              </label>
            ))}
          </fieldset>
          <div className="space-y-2 border-t border-[var(--hud-border-soft)] pt-3">
            {(['quiet', 'group', 'details', 'status', 'resume', 'screen'] as const).map((k) => (
              <label key={k} className="flex items-center gap-2">
                <input
                  type="checkbox"
                  disabled={k === 'resume' && !options.status}
                  checked={!!options[k]}
                  onChange={() =>
                    setDraft({
                      ...options,
                      [k]: !options[k],
                      ...(k === 'status' && options.status ? { resume: false } : {}),
                    })
                  }
                />
                {t(`settings.telegram.option.${k}`)}
              </label>
            ))}
          </div>
          <label className="block">
            {t('settings.telegram.projectRoot')}
            <Input
              className="mt-1"
              value={options.projectRoot ?? ''}
              maxLength={2048}
              autoComplete="off"
              spellCheck={false}
              onChange={(e) => setDraft({ ...options, projectRoot: e.currentTarget.value })}
            />
          </label>
          <p className="text-muted-foreground">{t('settings.telegram.panel')}</p>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              disabled={!draft}
              onClick={() => void send({ type: 'prefs', prefs: options })}
            >
              {t('settings.telegram.save')}
            </Button>
          </div>
        </div>
      )}
    </fieldset>
  );
}
