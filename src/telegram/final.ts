import { join, messageParts, styled, type Message } from './format';

// Render a small, explicit Markdown subset. Never pass model output to Telegram's
// markup parser. Unrecognized syntax and link destinations remain visible.
function line(text: string) {
  const heading = /^#{1,6}\s+(.+)$/.exec(text);
  const source = heading ? heading[1] : text.replace(/^(\s*)[-*] /, '$1• ');
  const parts: (Message | string)[] = [];
  let offset = 0;
  for (const match of source.matchAll(/`([^`]+)`|\*\*([^*]+)\*\*/g)) {
    parts.push(
      source.slice(offset, match.index),
      styled(match[1] ?? match[2], match[1] ? 'code' : 'bold'),
    );
    offset = match.index + match[0].length;
  }
  const result = join('', ...parts, source.slice(offset));
  return heading ? styled(result.text) : result;
}

function* blocks(text: string) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  let i = 0;
  while (i < lines.length) {
    if (!lines[i].trim()) {
      i++;
      continue;
    }
    const fence = /^ {0,3}(`{3,}|~{3,})/.exec(lines[i])?.[1];
    if (fence) {
      const start = ++i;
      while (i < lines.length && !lines[i].trim().startsWith(fence)) i++;
      const body = lines.slice(start, i++).join('\n');
      if (body.trim()) yield styled(body, 'pre');
      continue;
    }
    const start = i++;
    const table =
      lines[start].trimStart().startsWith('|') && /^\s*\|[\s:|-]+\|\s*$/.test(lines[i] ?? '');
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^ {0,3}(`{3,}|~{3,})/.test(lines[i]) &&
      (!table || lines[i].trimStart().startsWith('|'))
    )
      i++;
    const body = lines.slice(start, i);
    yield table ? styled(body.join('\n'), 'pre') : join('\n', ...body.map(line));
  }
}

// Leave space for the session and part number on every message. The body
// boundaries stay stable if the conversation is renamed between retries.
export function finalParts(text: string) {
  const parts: Message[] = [];
  for (const block of blocks(text)) {
    const last = parts.at(-1);
    if (
      last &&
      last.text.length + block.text.length + 2 <= 3500 &&
      last.entities.length + block.entities.length <= 88
    ) {
      parts[parts.length - 1] = join('\n\n', last, block);
    } else parts.push(...messageParts(block, 3500, 88));
  }
  return parts;
}

export function finalMessage(
  title: string,
  project: string | undefined,
  name: string | null | undefined,
  parts: Message[],
  index: number,
) {
  const label = [project, name].filter(Boolean).join(' · ').replace(/\s+/g, ' ').trim();
  const session = Array.from(label).slice(0, 180).join('');
  const number = parts.length > 1 ? ' · ' + (index + 1) + '/' + parts.length : '';
  return join('\n\n', join('\n', styled(title + number), session && '📁 ' + session), parts[index]);
}
