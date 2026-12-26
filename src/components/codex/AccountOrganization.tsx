import { useState } from 'react';
import { Star, StickyNote } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  accountColors,
  preferenceFor,
  preferenceKey,
  type AccountPreference,
} from '@/codex/accountPreferences';
import { useAccountPreferences } from '@/hooks/useAccountPreferences';
import type { CodexAccountRecord } from '@/codex/types';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { Input } from '@/components/ui/input';

function colorLabels(t: ReturnType<typeof useTranslation>['t']) {
  return {
    green: t('codex.organize.green'),
    blue: t('codex.organize.blue'),
    violet: t('codex.organize.violet'),
    amber: t('codex.organize.amber'),
    rose: t('codex.organize.rose'),
  };
}
const colors = {
  green: 'bg-emerald-500',
  blue: 'bg-blue-500',
  violet: 'bg-violet-500',
  amber: 'bg-amber-500',
  rose: 'bg-rose-500',
};

export function AccountMarks({ entry }: { entry: AccountPreference }) {
  const { t } = useTranslation();
  if (!entry.excludeFromRotation && !entry.favorite && !entry.tag && !entry.note && !entry.group)
    return null;
  return (
    <div className="text-muted-foreground mt-1 flex min-w-0 items-center gap-1.5 text-xs">
      {entry.excludeFromRotation && (
        <span className="text-foreground shrink-0 font-medium">
          {t('codex.organize.manualOnly')}
        </span>
      )}
      {entry.favorite && (
        <Star
          className="text-primary size-3 shrink-0 fill-current"
          aria-label={t('codex.organize.favorite')}
        />
      )}
      {entry.group && (
        <span className="truncate" title={entry.group}>
          {entry.group}
        </span>
      )}
      {entry.tag && (
        <>
          <span
            role="img"
            className={'size-2 shrink-0 rounded-full ' + colors[entry.color]}
            aria-label={colorLabels(t)[entry.color]}
          />
          <span className="truncate" title={entry.tag}>
            {entry.tag}
          </span>
        </>
      )}
      {entry.note && (
        <StickyNote className="size-3 shrink-0" aria-label={t('codex.organize.note')} />
      )}
    </div>
  );
}

export function AccountOrganization({ account }: { account: CodexAccountRecord }) {
  const { prefs, save } = useAccountPreferences();
  const { t } = useTranslation();
  const entry = preferenceFor(prefs, account);
  const [draft, setDraft] = useState(entry);
  const [saved, setSaved] = useState(false);
  const groups = [
    ...new Set(
      Object.values(prefs.entries)
        .map((row) => row.group)
        .filter(Boolean),
    ),
  ];
  function change(patch: Partial<AccountPreference>) {
    setSaved(false);
    setDraft((prev) => ({ ...prev, ...patch }));
  }
  return (
    <form
      className="space-y-3 border-y py-4 text-sm"
      onSubmit={(event) => {
        event.preventDefault();
        const next = {
          ...draft,
          archived: entry.archived && !account.isActive,
          group: draft.group.trim(),
          tag: draft.tag.trim(),
          note: draft.note.trim(),
        };
        if (save({ ...prefs, entries: { ...prefs.entries, [preferenceKey(account)]: next } })) {
          setDraft(next);
          setSaved(true);
        }
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">{t('codex.organize.title')}</h3>
        <Button
          size="sm"
          variant="outline"
          type="button"
          aria-pressed={draft.favorite}
          onClick={() => change({ favorite: !draft.favorite })}
        >
          <Star className={draft.favorite ? 'text-primary fill-current' : ''} />
          {t('codex.organize.favorite')}
        </Button>
      </div>
      <div className="flex items-start justify-between gap-3">
        <div>
          <label className="font-medium" htmlFor="exclude-from-rotation">
            {t('codex.organize.exclude')}
          </label>
          <p id="rotation-help" className="text-muted-foreground mt-1 text-xs leading-5">
            {t('codex.organize.excludeHelp')}
          </p>
        </div>
        <Switch
          id="exclude-from-rotation"
          aria-describedby="rotation-help"
          checked={draft.excludeFromRotation}
          onCheckedChange={(excludeFromRotation) => change({ excludeFromRotation })}
        />
      </div>
      <div className="grid grid-cols-2 gap-3">
        <label className="grid min-w-0 gap-1 text-xs">
          {t('codex.organize.group')}
          <Input
            list="saved-groups"
            maxLength={40}
            value={draft.group}
            onChange={(e) => change({ group: e.target.value })}
          />
        </label>
        <datalist id="saved-groups">
          {groups.map((group) => (
            <option value={group} key={group} />
          ))}
        </datalist>
        <label className="grid min-w-0 gap-1 text-xs">
          {t('codex.organize.tag')}
          <Input
            maxLength={24}
            value={draft.tag}
            onChange={(e) => change({ tag: e.target.value })}
          />
        </label>
      </div>
      <div
        role="radiogroup"
        aria-label={t('codex.organize.color')}
        className="flex items-center gap-1"
      >
        <span className="text-muted-foreground mr-1 text-xs">{t('codex.organize.color')}</span>
        {accountColors.map((color) => (
          <label key={color} className="relative grid size-8 place-items-center">
            <input
              type="radio"
              className="peer absolute inset-0 cursor-pointer opacity-0"
              name="tag-color"
              aria-label={colorLabels(t)[color]}
              checked={draft.color === color}
              onChange={() => change({ color })}
            />
            <span
              className={
                'ring-offset-background peer-checked:ring-foreground size-4 rounded-full ring-offset-2 peer-checked:ring-2 peer-focus-visible:outline-2 peer-focus-visible:outline-offset-4 ' +
                colors[color]
              }
            />
          </label>
        ))}
      </div>
      <label className="grid gap-1 text-xs">
        {t('codex.organize.note')}
        <textarea
          rows={2}
          maxLength={1000}
          className="bg-background focus-visible:ring-ring resize-y rounded-md border px-3 py-2 text-sm focus-visible:ring-2"
          value={draft.note}
          placeholder={t('codex.organize.local')}
          onChange={(e) => change({ note: e.target.value })}
        />
      </label>
      <div className="flex items-center justify-end gap-3">
        <span role="status" className="text-muted-foreground text-xs">
          {saved ? t('settings.saveState.saved') : ''}
        </span>
        <Button type="submit" size="sm">
          {t('codex.organize.save')}
        </Button>
      </div>
    </form>
  );
}
