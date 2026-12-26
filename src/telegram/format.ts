// Telegram indexes entities in UTF-16, just like String.length and slice.
// Keep untrusted commands, paths and questions literal, including markup characters.
type Entity = {
  type: 'bold' | 'italic' | 'code' | 'pre' | 'blockquote';
  offset: number;
  length: number;
};
export type Button = {
  text: string;
  callback_data: string;
  style?: 'primary' | 'success' | 'danger';
};
export type Message = {
  text: string;
  entities: Entity[];
  buttons?: Button[];
  forceReply?: boolean;
  context?: Message;
};
export function styled(text: string, type: Entity['type'] = 'bold'): Message {
  return { text, entities: text ? [{ type, offset: 0, length: text.length }] : [] };
}

type Segment = Message | string | false | undefined;
export function join(separator: string, ...segments: Segment[]): Message {
  let text = '';
  const entities: Entity[] = [];
  for (const part of segments) {
    if (!part || (typeof part !== 'string' && !part.text)) continue;
    if (text) text += separator;
    if (typeof part === 'string') text += part;
    else {
      for (const e of part.entities) entities.push({ ...e, offset: e.offset + text.length });
      text += part.text;
    }
  }
  return { text, entities };
}

const maxText = 4000;
const maxSpans = 90;
export function fits(message: Message) {
  return message.text.length <= maxText && message.entities.length <= maxSpans;
}

// Keep controls on the last part. Rebase spans when splitting inside a long command.
export function messageParts(message: Message, chars = maxText, spansLimit = maxSpans) {
  const { text, entities } = message;
  const parts: Message[] = message.context ? messageParts(message.context) : [];
  let start = 0;
  let first = 0;
  while (start < text.length) {
    let end = Math.min(
      text.length,
      start + chars,
      entities[first + spansLimit]?.offset ?? Infinity,
    );
    if (end < text.length) {
      const line = text.lastIndexOf('\n', end - 1);
      if (line >= start + (end - start) / 2) end = line + 1;
      if (/[\uD800-\uDBFF]/.test(text[end - 1])) end--;
    }
    const spans: Entity[] = [];
    while (first < entities.length && entities[first].offset < end) {
      const e = entities[first];
      const from = Math.max(e.offset, start);
      const to = e.offset + e.length;
      spans.push({ type: e.type, offset: from - start, length: Math.min(end, to) - from });
      if (to > end) break;
      first++;
    }
    parts.push({
      ...(end === text.length ? { buttons: message.buttons, forceReply: message.forceReply } : {}),
      text: text.slice(start, end),
      entities: spans,
    });
    start = end;
  }
  return parts;
}

export function keyboard({ buttons, forceReply }: Message) {
  if (!buttons?.length) return forceReply ? { force_reply: true } : undefined;
  const rows: Button[][] = [];
  for (const b of buttons) {
    const row = rows.at(-1);
    if (
      row?.length === 1 &&
      b.style === row[0].style &&
      b.text.length <= 12 &&
      row[0].text.length <= 12
    )
      row.push(b);
    else rows.push([b]);
  }
  return { inline_keyboard: rows, ...(forceReply && { force_reply: true }) };
}
