import { TooltipProvider, Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { Button } from '@/components/ui/button';
import { Loader2, RefreshCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useCodexStatus, useRefreshCodexStatus } from '@/hooks/useCodex';
import { useToast } from '@/components/ui/use-toast';
import { getLocalizedErrorMessage } from '@/utils/errorMessages';
import { readCodexQuota } from '@/codex/codexQuota';
import { formatQuota } from '@/localization/quota';
import { useQuotaClock } from '@/hooks/useQuotaClock';

export function StatusBar() {
  const { t, i18n } = useTranslation();
  const { toast } = useToast();
  const refresh = useRefreshCodexStatus();
  const codexStatus = useCodexStatus({
    enabled: true,
    refresh: false,
    refetchInterval: false,
  });
  const sessionIdentity = codexStatus.data?.session.email || t('statusBar.noSession');
  const now = useQuotaClock([codexStatus.data]);
  const quotaText = readCodexQuota(codexStatus.data, now)
    .windows.map((reading) => {
      const { label, value } = formatQuota(reading, i18n.language);
      return label + ' ' + value;
    })
    .join('\n');

  const handleRefresh = () => {
    void refresh.mutateAsync().catch((error) => {
      toast({
        title: t('statusBar.refreshFailedTitle'),
        description: getLocalizedErrorMessage(error, t, {
          fallbackKey: 'statusBar.refreshFailedDescription',
        }),
        variant: 'destructive',
      });
    });
  };

  const label = t('statusBar.codexRefreshLabel');
  const busy = refresh.isPending || codexStatus.isFetching;
  return (
    <TooltipProvider delayDuration={250}>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            disabled={busy}
            onClick={handleRefresh}
            aria-label={label}
          >
            {busy ? <Loader2 className="animate-spin" /> : <RefreshCw />}
          </Button>
        </TooltipTrigger>
        <TooltipContent side="bottom" className="p-3">
          <div className="font-semibold">{label}</div>
          <p className="mt-1 text-xs">
            {codexStatus.isLoading ? t('statusBar.checking') : sessionIdentity}
          </p>
          <p className="text-muted-foreground text-xs whitespace-pre-line">{quotaText}</p>
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
