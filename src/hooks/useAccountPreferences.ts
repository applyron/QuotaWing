import { useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { defaultPreferences, preferenceSchema, type Preferences } from '@/codex/accountPreferences';
import { useToast } from '@/components/ui/use-toast';

const key = 'quotawing.accountPreferences';
const listeners = new Set<() => void>();
function subscribe(listen: () => void) {
  listeners.add(listen);
  return () => {
    listeners.delete(listen);
  };
}
function load() {
  try {
    const content = localStorage.getItem(key);
    return content === null ? defaultPreferences : preferenceSchema.parse(JSON.parse(content));
  } catch {
    // Never overwrite unreadable notes with a new empty profile.
    return null;
  }
}
let state = load();
function snapshot() {
  return state;
}

export function useAccountPreferences() {
  const prefs = useSyncExternalStore(subscribe, snapshot);
  const { t } = useTranslation();
  const { toast } = useToast();
  function save(next: Preferences) {
    try {
      if (!state || prefs !== state) throw new Error('preferences unavailable');
      const checked = preferenceSchema.parse(next);
      localStorage.setItem(key, JSON.stringify(checked));
      state = checked;
      listeners.forEach((listen) => listen());
      return true;
    } catch {
      toast({ variant: 'destructive', title: t('codex.organize.failed') });
      return false;
    }
  }
  return { prefs: prefs ?? defaultPreferences, save, unavailable: !prefs };
}
