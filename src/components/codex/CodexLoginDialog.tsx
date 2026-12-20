import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, Loader2, ShieldCheck, ArrowRightLeft } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import {
  useCancelCodexLogin,
  useActivateCodexAccount,
  useCompleteCodexLogin,
  useStartCodexDeviceCodeLogin,
  useStartCodexLogin,
} from '@/hooks/useCodex';
import type { CodexAccountRecord, CodexLoginStartResult } from '@/codex/types';
import { getLocalizedErrorMessage } from '@/utils/errorMessages';

type CodexLoginDialogProps = {
  open: boolean;
  accountId?: string | null;
  onOpenChange: (open: boolean) => void;
  onCompleted: (accounts: CodexAccountRecord[]) => void;
};

function isCodexLoginTimeout(error: unknown): boolean {
  return String(error).includes('CODEX_LOGIN_TIMEOUT');
}

export function CodexLoginDialog({
  open,
  accountId,
  onOpenChange,
  onCompleted,
}: CodexLoginDialogProps) {
  const { t } = useTranslation();
  const [failure, setFailure] = useState<{ title: string; description: string } | null>(null);
  const startMutation = useStartCodexLogin();
  const startDeviceCodeMutation = useStartCodexDeviceCodeLogin();
  const completeMutation = useCompleteCodexLogin();
  const cancelMutation = useCancelCodexLogin();
  const activateMutation = useActivateCodexAccount();
  const [session, setSession] = useState<CodexLoginStartResult | null>(null);
  const [startRequested, setStartRequested] = useState(false);
  const [completionKey, setCompletionKey] = useState<string | null>(null);
  const [completionRetryNonce, setCompletionRetryNonce] = useState(0);
  const [completedAccounts, setCompletedAccounts] = useState<CodexAccountRecord[]>([]);

  useEffect(() => {
    if (!open || startRequested || completedAccounts.length) {
      return;
    }

    setStartRequested(true);
    startMutation.mutate(accountId ? { accountId } : undefined, {
      onSuccess: setSession,
      onError: (error) => {
        setFailure({
          title: t('codex.loginDialog.startFailedTitle'),
          description: getLocalizedErrorMessage(error, t),
        });
      },
    });
  }, [accountId, open, startMutation, startRequested, completedAccounts.length, t]);

  useEffect(() => {
    if (open) {
      return;
    }

    setFailure(null);
    setSession(null);
    setStartRequested(false);
    setCompletionKey(null);
    setCompletionRetryNonce(0);
    setCompletedAccounts([]);
  }, [open]);

  const currentCompletionKey = useMemo(
    () => (session ? `${session.sessionId}:${session.mode}:${completionRetryNonce}` : null),
    [completionRetryNonce, session],
  );

  useEffect(() => {
    if (!open || !session || !currentCompletionKey || completionKey === currentCompletionKey) {
      return;
    }

    setCompletionKey(currentCompletionKey);
    completeMutation.mutate(session.sessionId, {
      onSuccess: (result) => {
        setCompletedAccounts(result.accounts);
        onCompleted(result.accounts);
        setSession(null);
        setCompletionKey(null);
        setStartRequested(false);
        setCompletionRetryNonce(0);
      },
      onError: (error) => {
        if (!open || String(error).includes('CODEX_LOGIN_CANCELLED')) {
          return;
        }

        if (isCodexLoginTimeout(error)) {
          setCompletionKey(null);
          setCompletionRetryNonce((value) => value + 1);
          return;
        }

        setFailure({
          title: t('codex.loginDialog.completeFailedTitle'),
          description: getLocalizedErrorMessage(error, t),
        });
      },
    });
  }, [completeMutation, completionKey, currentCompletionKey, onCompleted, open, session, t]);

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen && session) {
      cancelMutation.mutate(session.sessionId);
    }
    if (!nextOpen) {
      setSession(null);
      setStartRequested(false);
      setCompletionKey(null);
      setCompletionRetryNonce(0);
      setCompletedAccounts([]);
    }
    onOpenChange(nextOpen);
  };

  const handleUseDeviceCode = () => {
    setFailure(null);
    if (session) {
      cancelMutation.mutate(session.sessionId);
    }

    setSession(null);
    setCompletionKey(null);
    setCompletionRetryNonce(0);
    startDeviceCodeMutation.mutate(accountId ? { accountId } : undefined, {
      onSuccess: setSession,
      onError: (error) => {
        setFailure({
          title: t('codex.loginDialog.startFailedTitle'),
          description: getLocalizedErrorMessage(error, t),
        });
      },
    });
  };

  const isStarting =
    startMutation.isPending || startDeviceCodeMutation.isPending || (!session && startRequested);
  const isWaitingForCompletion = Boolean(session && completeMutation.isPending);
  const isDeviceCode = session?.mode === 'device-code';
  const isReauth = Boolean(accountId);
  const currentStep = completedAccounts.length > 0 ? 3 : session ? 2 : 1;

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="login-flow">
        <DialogHeader>
          <DialogTitle>
            {isReauth ? t('codex.loginDialog.reauthTitle') : t('codex.loginDialog.title')}
          </DialogTitle>
          <DialogDescription>
            {isDeviceCode
              ? t('codex.loginDialog.deviceDescription')
              : isReauth
                ? t('codex.loginDialog.reauthBrowserDescription')
                : t('codex.loginDialog.browserDescription')}
          </DialogDescription>
        </DialogHeader>

        <div className="grid grid-cols-3 gap-2" aria-label={t('codex.loginDialog.progressLabel')}>
          {[1, 2, 3].map((step) => (
            <div
              key={step}
              className="flex items-center gap-2 text-xs"
              aria-current={step === currentStep ? 'step' : undefined}
            >
              <span
                aria-hidden
                className={`grid size-6 shrink-0 place-items-center rounded-full ${step <= currentStep ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground'}`}
              >
                {step < currentStep ? <Check size={14} /> : step}
              </span>
              <span className={step === currentStep ? 'font-semibold' : 'text-muted-foreground'}>
                {t(`codex.loginDialog.steps.${step}`)}
              </span>
            </div>
          ))}
        </div>

        {failure ? (
          <div
            role="alert"
            className="rounded-xl border border-[var(--hud-danger-soft-border)] bg-[var(--hud-danger-soft-bg)] p-4 text-sm"
          >
            <strong>{failure.title}</strong>
            <p className="mt-1 break-words">{failure.description}</p>
            <Button
              className="mt-3"
              size="sm"
              disabled={cancelMutation.isPending}
              onClick={() => {
                if (session) cancelMutation.mutate(session.sessionId);
                setSession(null);
                setCompletionKey(null);
                setCompletionRetryNonce(0);
                setFailure(null);
                setStartRequested(false);
              }}
            >
              {t('action.retry')}
            </Button>
          </div>
        ) : completedAccounts.length > 0 ? (
          <div
            className="rounded-xl border border-[var(--hud-success-soft-border)] bg-[var(--hud-success-soft-bg)] p-4"
            role="status"
          >
            <div className="flex items-center gap-2 text-sm font-semibold">
              <ShieldCheck className="text-primary h-4 w-4" />
              {t('codex.loginDialog.completedTitle')}
            </div>
            <div className="mt-3 space-y-2">
              {completedAccounts.map((account) => (
                <div
                  key={account.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-[var(--hud-panel-elevated)] px-3 py-2 text-sm"
                >
                  <span className="min-w-0 truncate">
                    {account.label || account.email || account.accountId}
                  </span>
                  {!account.isActive ? (
                    <Button
                      size="sm"
                      onClick={() => activateMutation.mutate(account.id)}
                      disabled={
                        activateMutation.isPending ||
                        activateMutation.activation.trackingUnavailable
                      }
                    >
                      <ArrowRightLeft className="h-3.5 w-3.5" /> {t('codex.actions.activate')}
                    </Button>
                  ) : (
                    <span className="text-primary inline-flex items-center gap-1 text-xs font-semibold">
                      <Check className="h-3.5 w-3.5" /> {t('codex.cardActive')}
                    </span>
                  )}
                </div>
              ))}
            </div>
          </div>
        ) : isDeviceCode && session ? (
          <div className="space-y-3 rounded-lg border border-[var(--hud-border-soft)] p-4">
            <div>
              <div className="text-muted-foreground text-xs">
                {t('codex.loginDialog.verificationUrl')}
              </div>
              <div className="text-foreground font-mono text-sm break-all">
                {session.verificationUrl}
              </div>
            </div>
            <div>
              <div className="text-muted-foreground text-xs">{t('codex.loginDialog.userCode')}</div>
              <div className="text-foreground font-mono text-2xl font-bold tracking-[0.2em]">
                {session.userCode}
              </div>
            </div>
          </div>
        ) : (
          <div className="text-muted-foreground rounded-lg border border-[var(--hud-border-soft)] p-4 text-sm">
            {isStarting ? t('codex.loginDialog.starting') : t('codex.loginDialog.browserOpened')}
          </div>
        )}

        {isWaitingForCompletion && completedAccounts.length === 0 ? (
          <div className="text-muted-foreground flex items-center gap-2 text-sm">
            <Loader2 className="h-4 w-4 animate-spin" />
            {isDeviceCode
              ? t('codex.loginDialog.waitingForDeviceCode')
              : t('codex.loginDialog.waitingForBrowser')}
          </div>
        ) : null}

        <DialogFooter>
          {!isDeviceCode && completedAccounts.length === 0 ? (
            <Button
              variant="ghost"
              onClick={handleUseDeviceCode}
              disabled={
                startMutation.isPending ||
                startDeviceCodeMutation.isPending ||
                cancelMutation.isPending
              }
            >
              {t('codex.loginDialog.useDeviceCode')}
            </Button>
          ) : null}
          <Button
            variant="outline"
            onClick={() => handleOpenChange(false)}
            disabled={cancelMutation.isPending}
          >
            {completedAccounts.length > 0 ? t('action.close') : t('action.cancel')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
