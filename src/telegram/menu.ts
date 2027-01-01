import type { BotApi, Update } from './api';
import { join, styled, type Message } from './format';
import type { TelegramText } from './text';

function commands(w: TelegramText) {
  return [
    { command: 'panel', description: w.panel },
    { command: 'status', description: w.status },
    { command: 'projeler', description: w.projects },
    { command: 'oturumlar', description: w.sessions },
    { command: 'rapor', description: w.reports },
    { command: 'hesaplar', description: w.accounts },
  ] as const;
}

export async function installMenu(api: BotApi, owner: number, w: TelegramText) {
  await api.call('setMyCommands', {
    scope: { type: 'chat', chat_id: owner },
    commands: [...commands(w), { command: 'menu', description: w.menu }],
  });
  await api.call('setChatMenuButton', { chat_id: owner, menu_button: { type: 'commands' } });
}

export function menu(w: TelegramText): Message {
  return {
    ...join('\n\n', styled('QuotaWing  ·  ' + w.menu), w.menuHelp),
    buttons: commands(w).map(({ command, description }) => ({
      text: description,
      callback_data: 'qw:' + command,
    })),
  };
}

// A command sent while Telegram has a ForceReply open must never become
// a question response or an instruction to Codex.
export const reserved =
  /^\/(?:start|menu|status|oturumlar|hesaplar|panel|projeler|rapor)(?:@\w+)?(?:\s|$)/i;

export function menuAction(u: Update, bot: number) {
  const m = u.message,
    cb = u.callback_query;
  let command: string | undefined;
  if (cb) {
    if (!cb.message?.from?.is_bot || cb.message.from.id !== bot || !cb.data?.startsWith('qw:'))
      return;
    command = cb.data.slice(3);
  } else if (m && Math.abs(Date.now() - m.date * 1000) < 60000 && m.text?.trim().startsWith('/')) {
    command = m.text.trim().slice(1).toLowerCase();
  }
  if (command === 'panel' || command === 'projeler' || command === 'rapor')
    return { type: command } as const;
  if (command === 'menu' || command === 'start') return { type: 'menu' } as const;
  if (command === 'status' || command === 'oturumlar') return { type: command } as const;
  if (command === 'hesaplar') return { type: 'hesaplar', page: 0 } as const;
  const page = cb && /^hesaplar\.(\d{1,6})$/.exec(command ?? '');
  if (page) return { type: 'hesaplar', page: Number(page[1]) } as const;
}
