import path from 'node:path';
import { z } from 'zod';
import type { DesktopTask, Pending } from './tasks';

export type Question = {
  id: string;
  title: string;
  choices: string[];
  descriptions?: string[];
  free: boolean;
};
type Decision = 'accept' | 'decline' | 'cancel';
const text = z.string().refine((s) => !!s.trim());
const permissionProfile = z.strictObject({
  network: z.strictObject({ enabled: z.boolean().nullable() }).nullish(),
  fileSystem: z
    .strictObject({
      read: z.array(text).nullish(),
      write: z.array(text).nullish(),
      globScanMaxDepth: z.int().optional(),
      entries: z
        .array(
          z.strictObject({
            access: z.enum(['read', 'write', 'deny']),
            path: z.discriminatedUnion('type', [
              z.strictObject({ type: z.literal('path'), path: text }),
              z.strictObject({ type: z.literal('glob_pattern'), pattern: text }),
              z.strictObject({
                type: z.literal('special'),
                value: z.strictObject({
                  kind: text,
                  subpath: z.string().nullish(),
                  path: z.string().optional(),
                }),
              }),
            ]),
          }),
        )
        .optional(),
    })
    .nullish(),
});
const changes = z
  .array(
    z.object({
      path: text,
      kind: z.object({
        type: z.enum(['add', 'update', 'delete']),
        move_path: z.string().nullish(),
      }),
    }),
  )
  .min(1);
type Changes = z.infer<typeof changes>;
export type Approval = {
  kind: 'command' | 'file' | 'permission';
  decisions: Decision[];
  reason?: string;
  cwd?: string;
  environment?: string;
  command?: string;
  stdin?: boolean;
  network?: string;
  permissions?: z.infer<typeof permissionProfile>;
  files?: Changes;
  root?: string;
};
export type Prompt = { kind: 'input' | 'async'; questions: Question[] } | Approval;

const direct = z.object({
  id: text,
  isSecret: z.boolean(),
  isOther: z.boolean(),
  question: text,
  options: z.array(z.object({ label: text, description: z.string().optional() })).nullish(),
});
const asyncQuestion = z.object({ title: text, options: z.array(text).nullish() });
export function questions(raw: unknown, structured: boolean): Question[] | undefined {
  const parsed = structured
    ? z.array(direct).min(1).safeParse(raw)
    : z.array(asyncQuestion).min(1).safeParse(raw);
  if (!parsed.success) return;
  const qs = parsed.data.map((q, i) =>
    'question' in q
      ? {
          id: q.id,
          title: q.question,
          choices: q.options?.map((o) => o.label) ?? [],
          descriptions: q.options?.map((o) => o.description ?? ''),
          free: q.isOther || !q.options?.length,
        }
      : { id: String(i), title: q.title, choices: q.options ?? [], free: true },
  );
  if (new Set(qs.map((q) => q.id)).size !== qs.length) return;
  return qs;
}

// Keep the fields needed for the current decision in memory only, never the patch diff.
const tickets = new WeakMap<Pending, Prompt>();
const asyncItems = new WeakMap<DesktopTask, { id: string; prompt: Prompt }>();
const patches = new WeakMap<DesktopTask, { turn: string; id: string; files: Changes }>();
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
  const files = changes.safeParse(raw).data;
  if (!files || !task.turnId) return;
  for (const f of files) {
    f.path = path.relative(task.cwd, path.resolve(task.cwd, f.path)) || '.';
    if (f.kind.move_path)
      f.kind.move_path = path.relative(task.cwd, path.resolve(task.cwd, f.kind.move_path));
  }
  patches.set(task, { turn: task.turnId, id, files });
}
export function rememberTicket(task: DesktopTask, ticket: Pending, raw: unknown) {
  const p = z.record(z.string(), z.unknown()).safeParse(raw).data;
  if (!p) return;
  if (ticket.kind === 'input') {
    const qs = questions(p.questions, true);
    if (qs) tickets.set(ticket, { kind: 'input', questions: qs });
    return;
  }
  const reason = text.safeParse(p.reason).data;
  const context = {
    reason,
    cwd: text.safeParse(p.cwd).data,
    environment: text.safeParse(p.environmentId).data,
  };
  const decisions: Decision[] = ['accept', 'decline', 'cancel'];
  if (ticket.kind === 'file') {
    const patch = patches.get(task);
    const files =
      patch?.id === ticket.itemId && patch.turn === task.turnId ? patch.files : undefined;
    const root = text.safeParse(p.grantRoot).data;
    tickets.set(ticket, {
      kind: 'file',
      reason,
      files,
      root,
      decisions: files || root ? decisions : ['decline', 'cancel'],
    });
    return;
  }
  if (ticket.kind === 'permission') {
    const permissions = permissionProfile.safeParse(p.permissions).data;
    tickets.set(ticket, {
      kind: 'permission',
      ...context,
      permissions,
      decisions:
        permissions?.network || permissions?.fileSystem ? ['accept', 'decline'] : ['decline'],
    });
    return;
  }
  const command = text.safeParse(p.command).data;
  const target = z.object({ host: text, protocol: text }).safeParse(p.networkApprovalContext).data;
  const network = target && target.protocol + '://' + target.host;
  const permissions = permissionProfile.safeParse(p.additionalPermissions).data;
  const available = p.availableDecisions;
  const offered = Array.isArray(available)
    ? decisions.filter((d) => available.includes(d))
    : decisions;
  const described =
    (command || network) &&
    (!p.networkApprovalContext || network) &&
    (!p.additionalPermissions || permissions);
  tickets.set(ticket, {
    kind: 'command',
    ...context,
    command,
    stdin: p.kind === 'writeStdin',
    network,
    permissions,
    decisions: described ? offered : offered.filter((d) => d !== 'accept'),
  });
}
export function decisionBody(prompt: Prompt, answers: string[]) {
  if (prompt.kind === 'input' || prompt.kind === 'async') {
    if (
      prompt.questions.length !== answers.length ||
      prompt.questions.some(
        (q, i) => !q.choices.includes(answers[i]) && (!q.free || !answers[i]?.trim()),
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
  if (prompt.kind === 'permission') {
    const { network, fileSystem } = prompt.permissions ?? {};
    return {
      permissions:
        answers[0] === 'accept'
          ? { ...(network && { network }), ...(fileSystem && { fileSystem }) }
          : {},
      scope: 'turn',
    };
  }
  return { decision: answers[0] };
}
