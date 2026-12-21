import path from 'node:path';
import { fingerprint } from '../codex/desktop/recovery';
import type { DesktopTask } from '../codex/desktop/tasks';
import type { Approval } from '../codex/desktop/prompts';
import { page, type Card } from './actions';
import type { TelegramText } from './text';

export function taskLabel(t: DesktopTask, w: TelegramText, details: boolean) {
  const project = details && path.basename(t.cwd).replace(/[\r\n]/g, ' ');
  const name = project || '#' + fingerprint(t.cwd).slice(0, 6);
  const progress = t.summary().progress;
  return [
    w.project + ' · ' + name,
    w.task + ' #' + fingerprint(t.threadId).slice(0, 6),
    progress && progress.done + '/' + progress.total + ' ' + w.step,
  ]
    .filter(Boolean)
    .join('   ');
}

function approvalText(p: Approval, w: TelegramText) {
  const lines: string[] = [];
  const field = (label: string, value?: string) => {
    if (value) lines.push(label + ' · ' + value);
  };
  field(w.reason, p.reason);
  field(w.environment, p.environment);
  field(w.folder, p.cwd);
  field(p.stdin ? w.stdin : w.run, p.command);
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
    lines.push(w.unavailable);
  return lines.join('\n');
}

export function cardMessage(card: Card, w: TelegramText, details: boolean) {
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
  const header =
    title +
    (count > 1 && details ? ' · ' + (card.answers.length + 1) + '/' + count : '') +
    '\n' +
    taskLabel(o.task, w, details);
  if (!o.goal && (!details || !p))
    return { text: [header, details ? w.unavailable : w.masked, w.local].join('\n') };
  const { labels, free } = page(card);
  const numbered = !!q && labels.some((s) => s.length > 28 || /[\r\n]/.test(s));
  const options = q?.choices.map((s, i) =>
    [String(i + 1) + '. ' + s, q.descriptions?.[i]].filter(Boolean).join(' — '),
  );
  const body =
    p && 'decisions' in p
      ? approvalText(p, w)
      : [q?.title, options?.join('\n')].filter(Boolean).join('\n\n');
  const buttons = labels.map((value, i) => ({
    text: q
      ? numbered
        ? w.option(i + 1)
        : value
      : value === 'accept' && p?.kind === 'permission'
        ? w.grant
        : w[value as 'accept' | 'decline' | 'cancel' | 'resume'],
    callback_data: card.nonce + '.' + i,
  }));
  const instructions = [q && labels.length && (numbered ? w.number : w.choose), free && w.reply]
    .filter(Boolean)
    .join('\n');
  const until =
    buttons.length || free
      ? w.deadline + ' · ' + new Date(o.expires).toTimeString().slice(0, 8)
      : w.local;
  return { text: [header, body, instructions, until].filter(Boolean).join('\n\n'), buttons };
}

// Preserve the subject in chat history without copying the user's written answer.
export function outcomeMessage(card: Card, w: TelegramText, details: boolean, outcome: string) {
  const { task, prompt } = card.offer;
  const subject =
    details &&
    prompt &&
    ('questions' in prompt
      ? prompt.questions[card.answers.length].title
      : prompt.reason || prompt.command || prompt.files?.[0]?.path || w[prompt.kind]);
  const context =
    subject &&
    Array.from(subject).slice(0, 300).join('') + (Array.from(subject).length > 300 ? '…' : '');
  return [outcome, taskLabel(task, w, details), context].filter(Boolean).join('\n');
}

// Keep complete choices and commands. Attach controls only to the final part.
export function messageParts(text: string) {
  const parts: string[] = [];
  while (text.length > 4000) {
    let end = text.lastIndexOf('\n', 4000);
    if (end < 2000) end = 4000;
    if (/[\uD800-\uDBFF]/.test(text[end - 1])) end--;
    parts.push(text.slice(0, end));
    text = text.slice(end);
  }
  parts.push(text);
  return parts;
}
