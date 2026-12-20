import path from 'node:path';
import { z } from 'zod';
import type { DesktopTask, Pending } from './tasks';

export type Question = { id: string; title: string; choices: string[]; free: boolean };
type Decision = 'accept' | 'decline' | 'cancel';
export type Prompt =
  | { kind: 'input' | 'async'; questions: Question[] }
  | { kind: 'command' | 'file' | 'permission'; summary: string; decisions: Decision[] };

const sensitive =
  /(?:password|passwd|passphrase|token|secret|private|credential|parola|şifre|sifre|gizli|anahtar|doğrulama|kimlik|kredi kart|bank|api[ _-]?key|access key|otp|pin code|cookie|bearer|authorization|recovery code|\d{5}|[\p{L}\d]{23}|[a-z]+\.[a-z]{2,}(?:\s|$))/iu;
export function displayable(s: string) {
  return (
    s.trim().length > 0 &&
    s.length <= 140 &&
    /^[\p{L}\p{M}\d .,?!()'’+-]+$/u.test(s) &&
    !sensitive.test(s)
  );
}
const label = z.string().max(50).refine(displayable);
const title = z.string().refine(displayable);
const direct = z.object({
  id: z.string().min(1).max(128),
  isSecret: z.literal(false),
  isOther: z.boolean(),
  question: title,
  options: z.array(z.object({ label })).min(1).max(8).nullable(),
});
const asyncQuestion = z.object({ title, options: z.array(label).min(1).max(8).nullable() });
export function questions(raw: unknown, structured: boolean): Question[] | undefined {
  const parsed = structured
    ? z.array(direct).min(1).max(6).safeParse(raw)
    : z.array(asyncQuestion).min(1).max(6).safeParse(raw);
  if (!parsed.success) return;
  const qs = parsed.data.map((q, i) =>
    'question' in q
      ? {
          id: q.id,
          title: q.question,
          choices: q.options?.map((o) => o.label) ?? [],
          free: q.isOther || !q.options,
        }
      : { id: String(i), title: q.title, choices: q.options ?? [], free: true },
  );
  if (
    new Set(qs.map((q) => q.id)).size !== qs.length ||
    qs.some((q) => new Set(q.choices).size !== q.choices.length)
  )
    return;
  return qs;
}
// Never retain raw tool payloads or model output. An unrecognised request stays local.
const tickets = new WeakMap<Pending, Prompt>();
const asyncItems = new WeakMap<DesktopTask, { id: string; prompt: Prompt }>();
const patches = new WeakMap<DesktopTask, { turn: string; id: string; summary: string }>();
export const ticketPrompt = (ticket: Pending) => tickets.get(ticket);
export function asyncPrompt(task: DesktopTask) {
  const q = asyncItems.get(task);
  return q && task.questionId === q.id ? q.prompt : undefined;
}
export function rememberQuestion(task: DesktopTask, id: string, raw: unknown) {
  asyncItems.delete(task);
  const qs = questions(raw, false);
  if (qs) asyncItems.set(task, { id, prompt: { kind: 'async', questions: qs } });
}
export function rememberPatch(task: DesktopTask, id: string, raw: unknown) {
  patches.delete(task);
  const parsed = z
    .array(
      z.object({
        path: z.string(),
        kind: z.object({ type: z.enum(['add', 'update']), move_path: z.nullish(z.null()) }),
      }),
    )
    .length(1)
    .safeParse(raw);
  if (!parsed.success || !task.turnId) return;
  const f = parsed.data[0];
  const name = path.relative(task.cwd, path.resolve(task.cwd, f.path));
  if (!/^[a-zA-Z0-9 -]{1,48}\.(md|txt)$/.test(name) || !displayable(name.split('.')[0])) return;
  patches.set(task, { turn: task.turnId, id, summary: f.kind.type + ' · ' + name });
}
export function rememberTicket(task: DesktopTask, ticket: Pending, raw: unknown) {
  const p = z.record(z.string(), z.unknown()).safeParse(raw).data;
  if (!p) return;
  if (ticket.kind === 'input') {
    const qs = questions(p.questions, true);
    if (qs) tickets.set(ticket, { kind: 'input', questions: qs });
    return;
  }
  const decisions: Decision[] = ['accept', 'decline', 'cancel'];
  if (ticket.kind === 'file') {
    const patch = patches.get(task);
    if (!p.grantRoot && patch?.id === ticket.itemId && patch.turn === task.turnId)
      tickets.set(ticket, { kind: 'file', summary: patch.summary, decisions });
    return;
  }
  if (p.cwd !== task.cwd || (p.environmentId != null && p.environmentId !== 'local')) return;
  if (ticket.kind === 'permission') {
    if (
      z
        .strictObject({
          network: z.strictObject({ enabled: z.literal(true) }),
          fileSystem: z.null(),
        })
        .safeParse(p.permissions).success
    )
      tickets.set(ticket, {
        kind: 'permission',
        summary: 'network',
        decisions: ['accept', 'decline'],
      });
    return;
  }
  if (
    p.kind !== 'command' ||
    p.additionalPermissions ||
    p.networkApprovalContext ||
    typeof p.command !== 'string'
  )
    return;
  // Codex wraps a single local command for a login shell. Validate the whole
  // payload, including both quotes, before extracting the simple command.
  const cmd = /^\/(?:usr\/)?bin\/(?:ba|z)?sh -lc '([^']+)'$/.exec(p.command)?.[1] ?? p.command;
  if (
    !/^(?:pwd|date|whoami|printf [a-zA-Z0-9.-]{1,16}(?:_[a-zA-Z0-9.-]{1,16}){0,2})$/.test(cmd) ||
    sensitive.test(cmd)
  )
    return;
  const available = p.availableDecisions;
  const offered = Array.isArray(available) ? decisions.filter((d) => available.includes(d)) : [];
  if (offered.length) tickets.set(ticket, { kind: 'command', summary: cmd, decisions: offered });
}
export function decisionBody(prompt: Prompt, answers: string[]) {
  if (prompt.kind === 'input' || prompt.kind === 'async') {
    if (
      prompt.questions.length !== answers.length ||
      prompt.questions.some(
        (q, i) =>
          !q.choices.includes(answers[i]) &&
          (!q.free || !answers[i]?.trim() || answers[i].length > 1000),
      )
    )
      return;
    if (prompt.kind === 'input')
      return {
        answers: Object.fromEntries(
          prompt.questions.map((q, i) => [q.id, { answers: [answers[i]] }]),
        ),
      };
    return {
      type: 'text',
      text: answers.length === 1 ? answers[0] : answers.map((a, i) => i + 1 + '. ' + a).join('\n'),
    };
  }
  if (
    !('decisions' in prompt) ||
    answers.length !== 1 ||
    !prompt.decisions.includes(answers[0] as Decision)
  )
    return;
  if (prompt.kind === 'permission')
    return {
      permissions: answers[0] === 'accept' ? { network: { enabled: true } } : {},
      scope: 'turn',
    };
  return { decision: answers[0] };
}
