import { conversationTitles, type DesktopTask } from '../codex/desktop/tasks';
import type { Approval } from '../codex/desktop/prompts';
import { page, type Card } from './actions';
import type { telegramEvents } from '../types/telegram';
import type { TelegramText } from './text';
import { fits, join, styled, type Button, type Message } from './format';

function projectLabel(t: DesktopTask, details: boolean) {
  if (!details) return '';
  const project = t.summary().project;
  return project === '—'
    ? ''
    : ['📁 ' + project.replace(/[\r\n]/g, ' '), conversationTitles.get(t)]
        .filter(Boolean)
        .join(' · ');
}

export function taskLabel(t: DesktopTask, w: TelegramText, details: boolean) {
  const { progress } = t.summary();
  return [projectLabel(t, details), progress && progress.done + '/' + progress.total + ' ' + w.step]
    .filter(Boolean)
    .join(' · ');
}

export function notification(
  event: (typeof telegramEvents)[number] | 'disconnected' | 'empty' | 'paired' | 'test' | 'closed',
  w: TelegramText,
  label?: string,
) {
  return join(
    '\n',
    styled(w[event]),
    label,
    event === 'error' && w.errorHelp,
    (event === 'lost' || event === 'disconnected') && w.connectHelp,
  );
}

function approvalText(p: Approval, w: TelegramText) {
  const lines: Message[] = [];
  const field = (label: string, value?: string) => {
    if (value) lines.push(join(' · ', label, styled(value, 'code')));
  };
  if (p.reason) lines.push(styled(p.reason, 'blockquote'));
  field(w.environment, p.environment);
  field(w.folder, p.cwd);
  if (p.command)
    lines.push(join('\n', styled(p.stdin ? w.stdin : w.run), styled(p.command, 'pre')));
  field(w.network, p.network);
  field(w.root, p.root);
  for (const file of p.files ?? [])
    field(w[file.kind.type], file.path + (file.kind.move_path ? ' → ' + file.kind.move_path : ''));
  if (p.permissions?.network)
    field(w.network, p.permissions.network.enabled ? w.enabled : w.disabled);
  const fs = p.permissions?.fileSystem;
  for (const key of ['read', 'write'] as const)
    for (const file of fs?.[key] ?? []) field(w[key], file);
  for (const { access, path } of fs?.entries ?? []) {
    field(
      w[access],
      path.type === 'path'
        ? path.path
        : path.type === 'glob_pattern'
          ? path.pattern
          : [path.value.kind, path.value.path, path.value.subpath].filter(Boolean).join(' · '),
    );
  }
  if (fs?.globScanMaxDepth != null) field(w.depth, String(fs.globScanMaxDepth));
  if (!p.decisions.includes('accept') && !p.files && !p.command && !p.network && !p.permissions)
    lines.push(styled(w.unavailable, 'italic'));
  return join('\n', ...lines);
}

export function cardMessage(card: Card, w: TelegramText, details: boolean): Message {
  const { offer: o } = card;
  const p = o.prompt;
  const q = p && 'questions' in p ? p.questions[card.answers.length] : undefined;
  const count = p && 'questions' in p ? p.questions.length : 0;
  const type = p?.kind ?? o.ticket?.kind;
  const title = o.goal
    ? w.resumeTitle
    : type === 'command' || type === 'file' || type === 'permission'
      ? w[type]
      : w.question;
  const header = join(
    '\n',
    styled(title + (count > 1 && details ? ' · ' + (card.answers.length + 1) + '/' + count : '')),
    taskLabel(o.task, w, details),
  );
  if (!o.goal && (!details || !p))
    return join('\n', header, (details ? w.unavailable : w.masked) + ' ' + w.local);

  const { labels, free } = page(card);
  const numbered =
    q && (q.descriptions?.some(Boolean) || labels.some((s) => s.length > 28 || /[\r\n]/.test(s)));
  const options =
    numbered &&
    q.choices.map((s, i) => join(' — ', styled(String(i + 1) + '. ' + s), q.descriptions?.[i]));
  const body =
    p && 'decisions' in p
      ? approvalText(p, w)
      : join('\n\n', q?.title && styled(q.title, 'blockquote'), options && join('\n', ...options));
  const buttons = labels.map((value, i): Button => {
    const callback_data = card.nonce + '.' + i;
    if (q) return { text: numbered ? w.option(i + 1) : value, callback_data };
    if (value === 'accept')
      return {
        text: p?.kind === 'permission' ? w.grant : w.accept,
        style: 'success',
        callback_data,
      };
    if (value === 'resume') return { text: w.resume, style: 'primary', callback_data };
    if (value === 'cancel') return { text: w.cancel, style: 'danger', callback_data };
    return { text: w.decline, callback_data };
  });
  if (!buttons.length && !free) return join('\n\n', header, body, w.local);
  const deadline = '⏱ ' + w.deadline + ' ' + new Date(o.expires).toTimeString().slice(0, 8);
  const footer = styled(free ? w.reply + '\n' + deadline : deadline, 'italic');
  const message = join('\n\n', header, body, footer);
  // Long details stay neutral in history. Only the editable final message
  // advertises a pending decision, and it replies to the original details.
  const content = fits(message)
    ? message
    : {
        ...join('\n\n', header, footer),
        context: join('\n\n', styled(w.context), body),
      };
  return { ...content, buttons, forceReply: free };
}

export type Result =
  | 'closed'
  | 'expired'
  | 'check'
  | 'next'
  | 'resolved'
  | 'resumed'
  | 'accepted'
  | 'granted'
  | 'declined'
  | 'cancelled';

function excerpt(value: string) {
  const text = value.trim().replace(/\s+/gu, ' ');
  const chars = Array.from(text);
  if (chars.length <= 88) return text;
  const head = chars.slice(0, 87).join('');
  const space = head.lastIndexOf(' ');
  return (space >= 60 ? head.slice(0, space) : head) + '…';
}

function questionExcerpt(title: string) {
  const sentences = title.trim().split(/(?<=[.!?])\s+|\n+/u);
  return excerpt(sentences.findLast((s) => s.endsWith('?')) ?? title);
}

// Only a confirmed button selection can be quoted. Never reuse a free reply.
export function outcomeMessage(
  card: Card,
  w: TelegramText,
  details: boolean,
  outcome: Result,
  status: boolean,
  selection?: string,
): Message {
  const { task, prompt } = card.offer;
  const answered = outcome === 'resolved' || outcome === 'next';
  const q =
    details && (answered || outcome === 'expired') && prompt && 'questions' in prompt
      ? prompt.questions[card.answers.length]
      : undefined;
  const choice =
    q && answered && selection && q.choices.includes(selection) ? selection : undefined;
  const result = join(
    '\n\n',
    join('\n', styled(w[outcome]), projectLabel(task, details), outcome === 'check' && w.checkHelp),
    q &&
      join(
        '\n',
        styled(questionExcerpt(q.title), 'blockquote'),
        choice && styled('↳ ' + excerpt(choice)),
      ),
  );
  if (outcome === 'expired' && status)
    result.buttons = [{ text: w.refresh, callback_data: 'status', style: 'primary' }];
  return result;
}

// Repeated notifications without a visible project become a single count.
export function summary(items: Message[], title?: string) {
  const groups = new Map<string, { item: Message; count: number }>();
  for (const item of items) {
    const group = groups.get(item.text);
    if (group) group.count++;
    else groups.set(item.text, { item, count: 1 });
  }
  return join(
    '\n\n',
    title && styled(title),
    ...Array.from(groups.values(), ({ item, count }) =>
      count > 1 ? join(' ', item, '×' + count) : item,
    ),
  );
}
