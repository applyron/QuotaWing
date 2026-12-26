import { readCodexQuota } from '../codex/codexQuota';
import { prettifyCodexValue } from '../codex/codexMetadata';
import type { CodexAccountRecord } from '../codex/types';
import { formatQuota } from '../localization/quota';
import { join, styled, type Message } from './format';
import type { TelegramText } from './text';

const size = 10;
const clean = (value: string | null | undefined, limit: number) => {
  const chars = Array.from(value?.replace(/\s+/g, ' ').trim() ?? '');
  return chars.length > limit ? chars.slice(0, limit - 1).join('') + '…' : chars.join('');
};

function accountRow(a: CodexAccountRecord, n: number, w: TelegramText, now: number) {
  const snapshot = a.snapshot;
  const session = snapshot?.session;
  const quota = snapshot?.quota;
  const plan =
    prettifyCodexValue(session?.planType || quota?.planType) ||
    (session?.accountType === 'apiKey' || a.authMode === 'apikey' ? 'API' : w.unknownPlan);
  const identity = [
    ...new Set(
      [a.label, a.email || session?.email, a.workspace?.title]
        .map((v) => clean(v, 80))
        .filter(Boolean),
    ),
  ].join(' · ');
  const windows = readCodexQuota(snapshot, now).windows;
  function remaining(kind: 'fiveHours' | 'weekly') {
    const matches = windows.filter((win) => win.kind === kind);
    if (matches.length !== 1) return w.missingQuota;
    const reading = matches[0];
    if (reading.remaining === 0) return w.zeroQuota;
    return formatQuota(reading, w.locale).value;
  }
  return join(
    '\n',
    styled((a.isActive ? '🟢 ' : '') + n + '. ' + (clean(identity, 110) || w.unnamed)),
    join(
      ' · ',
      clean(plan, 28),
      a.isActive && w.activeAccount,
      session?.state === 'requires_login' && w.loginRequired,
    ),
    join(
      '  ·  ',
      join(' ', w.fiveHours, styled(remaining('fiveHours'))),
      join(' ', w.weekly, styled(remaining('weekly'))),
    ),
  );
}

export function accountPage(
  accounts: CodexAccountRecord[],
  requested: number,
  w: TelegramText,
  now = Date.now(),
): Message {
  const rows = [...accounts].sort((a, b) => Number(b.isActive) - Number(a.isActive));
  const pages = Math.max(1, Math.ceil(rows.length / size));
  const page = Math.min(requested, pages - 1);
  const start = page * size;
  const buttons = [];
  if (page > 0) buttons.push({ text: w.previousPage, callback_data: 'qw:hesaplar.' + (page - 1) });
  if (page + 1 < pages)
    buttons.push({ text: w.nextPage, callback_data: 'qw:hesaplar.' + (page + 1) });
  buttons.push(
    { text: w.reload, callback_data: 'qw:hesaplar.' + page },
    { text: w.menu, callback_data: 'qw:menu' },
  );
  const title =
    w.accounts + ' · ' + rows.length + (pages > 1 ? '  (' + (page + 1) + '/' + pages + ')' : '');
  return {
    ...join(
      '\n\n',
      join('\n', styled(title), rows.length ? w.quotaHelp : w.noAccounts),
      ...rows
        .slice(start, start + size)
        .map((account, i) => accountRow(account, start + i + 1, w, now)),
    ),
    buttons,
  };
}
