import { CheckCircle2, ChevronRight, Loader2, XCircle } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

export type BulkDeleteResult = {
  total: number;
  completed: number;
  succeeded: BulkDeleteAccount[];
  failed: BulkDeleteAccount[];
  skipped: BulkDeleteAccount[];
  running: boolean;
};

export type BulkDeleteAccount = {
  id: string;
  identity: string;
};

export function CodexDeleteAccountsDialog({
  open,
  targets,
  result,
  onOpenChange,
  onConfirm,
  onRetry,
}: {
  open: boolean;
  targets: BulkDeleteAccount[];
  result: BulkDeleteResult | null;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
  onRetry: () => void;
}) {
  const { t } = useTranslation();
  const complete = result && !result.running;
  return (
    <Dialog open={open} onOpenChange={(next) => !result?.running && onOpenChange(next)}>
      <DialogContent className="flex max-h-[calc(100vh-2rem)] flex-col overflow-hidden sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {complete ? t('codex.batch.resultTitle') : t('codex.batch.confirmTitle')}
          </DialogTitle>
          <DialogDescription>
            {complete
              ? t('codex.batch.resultDescription')
              : t('codex.batch.confirmDescription', { count: targets.length })}
          </DialogDescription>
        </DialogHeader>
        <div className="min-h-0 overflow-y-auto pr-1">
          {result ? (
            <div className="space-y-4" aria-live="polite">
              <div className="h-2 overflow-hidden rounded-full bg-[var(--hud-neutral-soft-bg)]">
                <div
                  className="meter-fill bg-primary"
                  style={{
                    transform:
                      'scaleX(' + (result.total ? result.completed / result.total : 1) + ')',
                  }}
                />
              </div>
              <div className="grid grid-cols-3 gap-2 text-center text-xs">
                <ResultPill
                  icon={CheckCircle2}
                  value={result.succeeded.length}
                  label={t('codex.batch.succeeded')}
                />
                <ResultPill
                  icon={XCircle}
                  value={result.failed.length}
                  label={t('codex.batch.failed')}
                  danger
                />
                <ResultPill
                  icon={ChevronRight}
                  value={result.skipped.length}
                  label={t('codex.batch.skipped')}
                />
              </div>
              <div className="space-y-3">
                <ResultAccountList label={t('codex.batch.succeeded')} accounts={result.succeeded} />
                <ResultAccountList
                  label={t('codex.batch.failed')}
                  accounts={result.failed}
                  danger
                />
                <ResultAccountList label={t('codex.batch.skipped')} accounts={result.skipped} />
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="rounded-xl border border-[var(--hud-danger-soft-border)] bg-[var(--hud-danger-soft-bg)] p-4 text-sm">
                {t('codex.batch.warning')}
              </div>
              <div>
                <div className="text-muted-foreground mb-2 text-xs font-semibold tracking-wide uppercase">
                  {t('codex.batch.targets')}
                </div>
                <ul className="space-y-1.5" data-testid="bulk-delete-targets">
                  {targets.map((target) => (
                    <li
                      key={target.id}
                      className="rounded-lg border border-[var(--hud-border-soft)] bg-[var(--hud-panel-alt)] px-3 py-2 text-sm break-words"
                    >
                      {target.identity}
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          )}
        </div>
        <DialogFooter className="shrink-0">
          {complete && result.failed.length > 0 ? (
            <Button variant="outline" onClick={onRetry}>
              {t('codex.batch.retryFailed')}
            </Button>
          ) : null}
          <Button
            variant={complete ? 'default' : 'destructive'}
            onClick={complete ? () => onOpenChange(false) : onConfirm}
            disabled={Boolean(result?.running)}
          >
            {result?.running ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            {complete ? t('action.close') : t('codex.batch.confirmAction')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ResultAccountList({
  label,
  accounts,
  danger = false,
}: {
  label: string;
  accounts: BulkDeleteAccount[];
  danger?: boolean;
}) {
  if (accounts.length === 0) {
    return null;
  }

  return (
    <section
      className={`rounded-xl border p-3 ${danger ? 'border-[var(--hud-danger-soft-border)] bg-[var(--hud-danger-soft-bg)]' : 'border-[var(--hud-border-soft)] bg-[var(--hud-panel-alt)]'}`}
    >
      <div className="text-xs font-semibold">{label}</div>
      <ul className="mt-2 space-y-1 text-sm">
        {accounts.map((account) => (
          <li key={account.id} className="break-words">
            {account.identity}
          </li>
        ))}
      </ul>
    </section>
  );
}

function ResultPill({
  icon: Icon,
  value,
  label,
  danger = false,
}: {
  icon: typeof CheckCircle2;
  value: number;
  label: string;
  danger?: boolean;
}) {
  return (
    <div
      className={`rounded-xl border p-3 ${danger ? 'border-[var(--hud-danger-soft-border)] bg-[var(--hud-danger-soft-bg)]' : 'border-[var(--hud-border-soft)] bg-[var(--hud-panel-alt)]'}`}
    >
      <Icon className="mx-auto h-4 w-4" />
      <div className="mt-1 text-base font-semibold tabular-nums">{value}</div>
      <div className="text-muted-foreground text-xs">{label}</div>
    </div>
  );
}
