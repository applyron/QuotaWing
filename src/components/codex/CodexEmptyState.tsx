import { useTranslation } from 'react-i18next';
import { Users, Loader2, Plus } from 'lucide-react';

import { Button } from '@/components/ui/button';

type CodexEmptyStateProps = {
  addPending: boolean;
  canAddAccount: boolean;
  onAddAccount: () => void;
};

export function CodexEmptyState({ addPending, canAddAccount, onAddAccount }: CodexEmptyStateProps) {
  const { t } = useTranslation();

  return (
    <div className="text-foreground rounded-xl border border-dashed py-16 text-center">
      <Users className="text-primary mx-auto size-9" />
      <div className="mt-4 text-lg font-semibold">{t('codex.emptyTitle')}</div>
      <div className="text-muted-foreground mt-2 text-sm">{t('codex.emptyDescription')}</div>
      <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
        <Button onClick={onAddAccount} disabled={addPending || !canAddAccount}>
          {addPending ? (
            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
          ) : (
            <Plus className="mr-2 h-4 w-4" />
          )}
          {t('codex.addAccount', t('codex.addAccount'))}
        </Button>
      </div>
    </div>
  );
}
