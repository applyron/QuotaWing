import { useTranslation } from 'react-i18next';
import { useToast } from '@/components/ui/use-toast';
import { getCodexAccountDisplayIdentity } from '@/codex/codexIdentity';
import { useEffect } from 'react';
import { collectNotifications, historySchema } from '@/codex/accountNotifications';
import type { CodexAccountRecord } from '@/codex/types';
import type { Preferences } from '@/codex/accountPreferences';

const key = 'quotawing.notificationHistory';

export function useAccountNotifications(
  accounts: CodexAccountRecord[],
  prefs: Preferences,
  isDashboard: () => boolean,
  activeNeedsLogin: boolean,
  paused: boolean,
) {
  const { t, i18n } = useTranslation();
  const { toast } = useToast();
  useEffect(() => {
    if (paused) return;
    // Wait for status and account cache updates from the same refresh to settle.
    const timer = window.setTimeout(() => {
      try {
        const saved = localStorage.getItem(key);
        // A damaged event cache must not permanently disable future alerts.
        let previous = {};
        if (saved !== null) {
          try {
            previous = historySchema.parse(JSON.parse(saved));
          } catch {
            localStorage.removeItem(key);
          }
        }
        const { counts, history, signIns } = collectNotifications(
          accounts,
          prefs,
          previous,
          Date.now(),
          activeNeedsLogin,
        );
        const content = JSON.stringify(history);
        if (content !== saved) localStorage.setItem(key, content);
        if (counts.login && document.hasFocus() && isDashboard()) {
          const identity = new Intl.ListFormat(i18n.language).format(
            signIns.map((account) =>
              getCodexAccountDisplayIdentity({
                ...account,
                planType: account.snapshot?.session.planType,
              }),
            ),
          );
          toast({
            title: t('dashboard.operationalAlerts.items.codexRequiresLogin.title'),
            description: t('dashboard.operationalAlerts.items.codexRequiresLogin.description', {
              identity,
            }),
            variant: 'destructive',
          });
          counts.login = 0;
        }
        if (counts.login || counts.low || counts.renewed) window.electron.notifyAccounts(counts);
      } catch {
        // Avoid a notification loop if durable deduplication is unavailable.
        console.warn('Account notification history unavailable');
      }
    }, 800);
    return () => window.clearTimeout(timer);
  }, [accounts, prefs, paused, activeNeedsLogin, t, i18n, toast, isDashboard]);
}
