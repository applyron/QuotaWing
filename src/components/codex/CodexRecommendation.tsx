import { useTranslation } from 'react-i18next';
import { ArrowRightLeft } from 'lucide-react';
import { recommendSwitch } from '@/codex/codexRecommendation';
import { getCodexAccountDisplayIdentity } from '@/codex/codexIdentity';
import type { CodexAccountRecord } from '@/codex/types';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { CodexQuotaMeters } from './CodexQuotaMeter';
import { maskCodexAccountId } from './accountViewModel';

export function CodexRecommendation({
  accounts,
  now,
  onActivate,
  standalone = false,
}: {
  accounts: CodexAccountRecord[];
  now: number;
  onActivate: (id: string) => void;
  standalone?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const recommendation = recommendSwitch(accounts, now);
  if (!recommendation) return null;
  const { account, minimum, reason } = recommendation;
  const identity = getCodexAccountDisplayIdentity({
    ...account,
    planType: account.snapshot?.session.planType,
  });
  const percent = new Intl.NumberFormat(i18n.language, {
    style: 'percent',
    maximumFractionDigits: 1,
  }).format(minimum / 100);
  const confirm = () => {
    if (recommendSwitch(accounts, Date.now())?.account.id === account.id) {
      onActivate(account.id);
    }
  };

  return (
    <div
      data-testid="account-recommendation"
      className={standalone ? 'next-account' : 'next-account comparison'}
    >
      <span className="bg-accent text-primary grid size-9 shrink-0 place-items-center rounded-full">
        <ArrowRightLeft aria-hidden size={17} />
      </span>
      <div className="min-w-0 flex-1 basis-52">
        <p className="text-foreground truncate text-sm font-semibold" title={identity}>
          <span className="text-accent-foreground">{t('codex.recommend.title')}</span>
          {standalone && ' · '}
          {identity}
        </p>
        <p className="text-muted-foreground mt-0.5 text-xs">
          {t(`codex.recommend.reasons.${reason}`)}{' '}
          {account.snapshot?.quota?.weeklyOnly
            ? t('codex.recommend.weeklyCapacity', { percent })
            : t('codex.recommend.capacity', { percent })}
        </p>
      </div>
      <Dialog key={account.id}>
        <DialogTrigger asChild>
          <Button size="sm" variant={standalone ? 'default' : 'outline'}>
            {t('codex.recommend.review')}
          </Button>
        </DialogTrigger>
        <DialogContent>
          <DialogTitle className="pr-6 break-words">
            {t('codex.recommend.confirmTitle', { identity })}
          </DialogTitle>
          <DialogDescription className="break-all">
            {[account.email, account.workspace?.title, maskCodexAccountId(account.accountId)]
              .filter(Boolean)
              .join(' · ')}
          </DialogDescription>
          <CodexQuotaMeters account={account} now={now} />
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline">{t('action.cancel')}</Button>
            </DialogClose>
            <DialogClose asChild>
              <Button onClick={confirm}>{t('codex.recommend.confirm')}</Button>
            </DialogClose>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
