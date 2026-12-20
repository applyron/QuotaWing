import { Loader2, TriangleAlert } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { useToast } from '@/components/ui/use-toast';
import { useResolveCodexAccountSwitchRecovery } from '@/hooks/useCodex';
import type { CodexAccountBridgeSnapshot } from '@/codex/types';
import { getLocalizedErrorMessage } from '@/utils/errorMessages';
import type { CodexActivationSnapshot } from '@/codex/codexActivationController';

export function CodexAccountBridgeStrip({
  snapshot,
  activation,
  onRetryActivation,
}: {
  snapshot?: CodexAccountBridgeSnapshot;
  activation?: CodexActivationSnapshot;
  onRetryActivation?: () => void;
}) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const resolveRecoveryMutation = useResolveCodexAccountSwitchRecovery();
  const state =
    snapshot?.state === 'recovery_required'
      ? 'recovery_required'
      : activation?.trackingUnavailable || activation?.errorCode
        ? 'blocked'
        : activation?.pending
          ? 'observing'
          : (snapshot?.state ?? 'idle');
  const isBusy = ['observing', 'preparing', 'switching', 'verifying', 'rolling_back'].includes(
    state,
  );
  const isWarning = state === 'blocked';
  const isDanger = state === 'recovery_required';
  const Icon = isBusy ? Loader2 : TriangleAlert;
  const tone = isDanger
    ? 'border-[var(--hud-danger-soft-border)] bg-[var(--hud-danger-soft-bg)]'
    : isWarning
      ? 'border-[var(--hud-warning-soft-border)] bg-[var(--hud-warning-soft-bg)]'
      : 'border-[var(--hud-border-soft)] bg-[var(--hud-panel-alt)]';

  if (state === 'idle' || state === 'completed') return null;
  return (
    <section
      className={`flex flex-col gap-3 rounded-xl border px-4 py-3 min-[720px]:flex-row min-[720px]:items-center min-[720px]:justify-between ${tone}`}
      aria-live="polite"
      aria-atomic="true"
      role={isDanger ? 'alert' : 'status'}
      data-testid="codex-account-bridge-strip"
      data-bridge-state={state}
    >
      <div className="flex min-w-0 items-start gap-3">
        <span className="mt-0.5 rounded-lg border border-current/15 p-1.5 text-current">
          <Icon className={`h-4 w-4 ${isBusy ? 'motion-safe:animate-spin' : ''}`} aria-hidden />
        </span>
        <div className="min-w-0">
          <div className="text-foreground flex flex-wrap items-baseline gap-x-2 text-sm font-semibold">
            {t('codex.bridge.title')}
            <span className="text-xs font-medium">{t(`codex.bridge.phase.${state}`)}</span>
          </div>
          <p className="text-muted-foreground mt-0.5 text-xs">
            {activation?.trackingUnavailable
              ? t('codex.errors.activationTrackingUnavailable')
              : activation?.errorCode
                ? getLocalizedErrorMessage(new Error(activation.errorCode), t)
                : activation?.pending
                  ? activation.uncertain
                    ? t('codex.bridge.observation.uncertain')
                    : t('codex.bridge.observation.pending')
                  : snapshot?.reasonCode
                    ? t(`codex.bridge.result.${snapshot.reasonCode}`)
                    : t(`codex.bridge.description.${state}`)}
          </p>
          {isDanger && <p className="mt-1 text-xs">{t('codex.recoveryHelp')}</p>}
        </div>
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-3">
        {activation?.canRetry ? (
          <Button
            size="sm"
            variant="outline"
            data-testid="codex-activation-retry"
            onClick={onRetryActivation}
          >
            {t('codex.bridge.observation.retry')}
          </Button>
        ) : null}
        {isDanger ? (
          <Button
            size="sm"
            variant="destructive"
            className="h-auto max-w-full whitespace-normal"
            data-testid="codex-bridge-resolve-recovery"
            disabled={resolveRecoveryMutation.isPending}
            onClick={() => {
              resolveRecoveryMutation.mutate(undefined, {
                onSuccess: (result) => {
                  toast({
                    title: t(`codex.bridge.recovery.outcome.${result.outcome}.title`),
                    description: t(`codex.bridge.recovery.outcome.${result.outcome}.description`),
                    variant: result.outcome === 'verification_failed' ? 'destructive' : 'default',
                  });
                },
                onError: (error) => {
                  toast({
                    title: t('codex.bridge.recovery.failedTitle'),
                    description: getLocalizedErrorMessage(error, t),
                    variant: 'destructive',
                  });
                },
              });
            }}
          >
            {resolveRecoveryMutation.isPending ? (
              <Loader2 className="mr-2 h-3.5 w-3.5 motion-safe:animate-spin" aria-hidden />
            ) : null}
            {t('codex.bridge.recovery.action')}
          </Button>
        ) : null}
      </div>
    </section>
  );
}
