import { z } from 'zod';
import { keyboard, type Message } from './format';

export const botToken = /^\d{5,16}:[a-zA-Z0-9_-]{30,80}$/;
const id = z.int().positive();
const chat = z.object({ type: z.string(), id: z.int() });
const user = z.object({ id, is_bot: z.boolean() });
const base = z.object({ message_id: id, chat, from: user.optional() });
export const update = z.object({
  update_id: z.int().nonnegative(),
  message: base
    .extend({
      text: z.string().optional(),
      date: z.int(),
      reply_to_message: base.optional(),
      forward_origin: z.unknown().optional(),
      via_bot: z.unknown().optional(),
    })
    .optional(),
  callback_query: z
    .object({ id: z.string(), data: z.string().optional(), from: user, message: base.optional() })
    .optional(),
});
export type Update = z.infer<typeof update>;
export function privateSender(u: Update) {
  const m = u.message ?? u.callback_query?.message;
  const sender = u.message?.from ?? u.callback_query?.from;
  if (
    !sender ||
    sender.is_bot ||
    !m ||
    m.chat.type !== 'private' ||
    m.chat.id !== sender.id ||
    u.message?.forward_origin ||
    u.message?.via_bot
  )
    return;
  return sender.id;
}
export class TelegramFault extends Error {
  constructor(
    readonly kind: 'webhook' | 'invalid' | 'conflict' | 'network' | 'rejected',
    readonly retry = 0,
  ) {
    super(kind);
  }
}
export class BotApi {
  private controller = new AbortController();
  constructor(private token: string) {}
  stop() {
    this.controller.abort();
  }
  async call(method: string, body: Record<string, unknown> = {}) {
    try {
      const result = await fetch('https://api.telegram.org/bot' + this.token + '/' + method, {
        method: 'POST',
        redirect: 'error',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.any([
          this.controller.signal,
          AbortSignal.timeout(method === 'getUpdates' ? 35000 : 12000),
        ]),
      });
      if (result.status === 409) throw new TelegramFault('conflict');
      if ([401, 404].includes(result.status)) throw new TelegramFault('invalid');
      const r = z
        .object({
          ok: z.boolean(),
          result: z.unknown().optional(),
          parameters: z.object({ retry_after: z.number().optional() }).optional(),
        })
        .parse(await result.json());
      if (!r.ok)
        throw new TelegramFault(
          result.status === 400 ? 'rejected' : 'network',
          r.parameters?.retry_after,
        );
      return r.result;
    } catch (e) {
      throw e instanceof TelegramFault ? e : new TelegramFault('network');
    }
  }
  async validate() {
    const bot = z
      .object({ username: z.string(), id, is_bot: z.literal(true) })
      .parse(await this.call('getMe'));
    if (z.object({ url: z.string() }).parse(await this.call('getWebhookInfo')).url)
      throw new TelegramFault('webhook');
    return bot;
  }
  async poll(offset: number) {
    const batch = await this.call('getUpdates', {
      offset,
      timeout: 24,
      allowed_updates: ['message', 'callback_query'],
    });
    return z.array(z.object({ update_id: z.int().nonnegative() }).loose()).parse(batch);
  }
  async send(owner: number, content: Message, quiet: boolean, replyTo?: number) {
    const m = await this.call('sendMessage', {
      chat_id: owner,
      text: content.text,
      entities: content.entities,
      disable_notification: quiet,
      protect_content: true,
      link_preview_options: { is_disabled: true },
      reply_parameters: replyTo ? { message_id: replyTo } : undefined,
      reply_markup: keyboard(content),
    });
    return z.object({ message_id: id }).parse(m).message_id;
  }
  async closeMessage(owner: number, message: number, content: Message) {
    await this.call('editMessageText', {
      chat_id: owner,
      message_id: message,
      text: content.text,
      entities: content.entities,
      link_preview_options: { is_disabled: true },
      reply_markup: keyboard(content) ?? { inline_keyboard: [] },
    });
  }
}
