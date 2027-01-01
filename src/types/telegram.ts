import { z } from 'zod';

export const telegramEvents = [
  'question',
  'approval',
  'done',
  'paused',
  'error',
  'quota',
  'account',
  'lost',
] as const;
export const telegramPrefs = z.strictObject({
  events: z.array(z.enum(telegramEvents)).max(8),
  quiet: z.boolean(),
  group: z.boolean(),
  details: z.boolean(),
  status: z.boolean(),
  resume: z.boolean(),
  projectRoot: z.string().max(2048).optional(),
  screen: z.boolean().optional(),
});
export type TelegramPrefs = z.infer<typeof telegramPrefs>;
export const initialTelegram: TelegramPrefs = {
  events: ['question', 'approval'],
  quiet: false,
  group: true,
  details: false,
  status: false,
  resume: false,
};
export const telegramAction = z.discriminatedUnion('type', [
  z.object({ type: z.literal('pair'), token: z.string().max(128) }),
  z.object({ type: z.literal('prefs'), prefs: telegramPrefs }),
  z.object({ type: z.enum(['read', 'disconnect', 'connect', 'test', 'delete']) }),
]);
const telegramState = z.enum([
  'off',
  'pairing',
  'connected',
  'tested',
  'expired',
  'webhook',
  'conflict',
  'invalid',
  'network',
  'vault',
  'storage',
  'busy',
]);
export const telegramView = z.object({
  state: telegramState,
  configured: z.boolean(),
  enabled: z.boolean(),
  paired: z.boolean(),
  bot: z.string(),
  code: z.string().optional(),
  expires: z.number().optional(),
  prefs: telegramPrefs,
});
export type TelegramAction = z.infer<typeof telegramAction>;
export type TelegramView = z.infer<typeof telegramView>;
