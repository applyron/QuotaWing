import { rememberTicket, rememberPatch, rememberQuestion } from './prompts';
import { z } from 'zod';
import type { TaskSummary } from '../../types/desktop';

const id = z.string().min(1);
const flag = z.enum(['waitingOnApproval', 'waitingOnUserInput']);
const goal = z.enum(['active', 'paused', 'blocked', 'usageLimited', 'budgetLimited', 'complete']);
const status = z.object({
  type: z.enum(['notLoaded', 'idle', 'systemError', 'active']),
  activeFlags: z.array(flag).optional(),
});
const item = z.object({
  id: z.string().optional(),
  type: z.string(),
  questions: z.array(z.unknown()).nullish(),
  status: z.unknown().optional(),
});
// These items have no operation status in the Codex protocol. In particular,
// image views and web searches never acquire a "completed" status in history.
const passive = new Set([
  'userMessage',
  'agentMessage',
  'reasoning',
  'plan',
  'contextCompaction',
  'imageView',
  'webSearch',
  'sleep',
  'hookPrompt',
  'functionCallOutput',
  'enteredReviewMode',
  'exitedReviewMode',
  'subAgentActivity',
]);
const operations = new Set([
  'commandExecution',
  'fileChange',
  'mcpToolCall',
  'dynamicToolCall',
  'collabAgentToolCall',
  'imageGeneration',
]);

// Only a running command can be interrupted with its turn. Resume the turn
// through Codex without sending any command or replaying tool calls.
export function canResumeStep(step: z.infer<typeof item>) {
  if (passive.has(step.type)) return true;
  if (!step.id || !operations.has(step.type)) return false;
  switch (step.status) {
    case 'completed':
    case 'failed':
      return true;
    case 'declined':
      return step.type === 'commandExecution' || step.type === 'fileChange';
    case 'interrupted':
      return step.type === 'commandExecution' || step.type === 'collabAgentToolCall';
    case 'inProgress':
      return step.type === 'commandExecution';
    default:
      return false;
  }
}

// A reply can be appended inside the same turn. Use the same ordering for
// live events and recovery snapshots, independently of native approval flags.
export function pendingQuestion(items: z.infer<typeof item>[]) {
  return (
    items.findLast(
      (i) => i.type === 'userMessage' || (i.type === 'agentMessage' && !!i.questions?.length),
    )?.type === 'agentMessage'
  );
}

export function isQuotaFailure(turn: {
  status: string;
  error?: { codexErrorInfo?: unknown } | null;
}) {
  return turn.status === 'failed' && turn.error?.codexErrorInfo === 'usageLimitExceeded';
}
const turn = z.object({
  error: z.object({ codexErrorInfo: z.unknown().optional() }).nullish(),
  id,
  status: z.enum(['inProgress', 'completed', 'interrupted', 'failed']),
  items: z.array(item).optional(),
});
export const threadSchema = z.object({
  id,
  cwd: id,
  name: z.string().nullish(),
  status,
  turns: z.array(turn).optional(),
});
type Thread = z.infer<typeof threadSchema>;
const methods: ReadonlyMap<string, RequestKind> = new Map([
  ['item/commandExecution/requestApproval', 'command'],
  ['item/fileChange/requestApproval', 'file'],
  ['item/permissions/requestApproval', 'permission'],
  ['item/tool/requestUserInput', 'input'],
] as const);
type RequestKind = 'command' | 'file' | 'permission' | 'input';
type Outcome = 'answered' | 'cleared' | 'interrupted' | 'expired';
export interface Scope {
  instance: string;
  account: string;
  workspace: string;
}
export interface Pending extends Scope {
  threadId: string;
  cwd: string;
  turnId: string;
  itemId: string;
  requestId: number | string;
  kind: RequestKind;
  deadline: number | null;
}

const turnPlan = z.array(z.object({ status: z.enum(['pending', 'inProgress', 'completed']) }));
const eventSchema = z.object({
  method: id,
  id: z.union([id, z.number().int()]).optional(),
  params: z.object({
    threadId: id,
    turnId: id.nullish(),
    itemId: id.optional(),
    requestId: z.union([id, z.number().int()]).optional(),
    startedAtMs: z.number().nonnegative().optional(),
    autoResolutionMs: z.number().nonnegative().nullish(),
    status: status.optional(),
    turn: turn.optional(),
    item: item.optional(),
    goal: z.object({ status: goal }).optional(),
  }),
});

// Keep optional display titles out of snapshots, diagnostics and recovery records.
export const conversationTitles = new WeakMap<DesktopTask, string>();
export function rememberTitle(task: DesktopTask, name: unknown) {
  if (typeof name === 'string' && name.trim())
    conversationTitles.set(
      task,
      Array.from(name.replace(/\s+/g, ' ').trim()).slice(0, 84).join(''),
    );
  else conversationTitles.delete(task);
}
// Only routing identifiers and state survive parsing. No message text, answers,
// command lines or model output are exposed by the task registry.
export class DesktopTask {
  private acknowledged = new WeakSet<Pending>();
  wasResolved(ticket: Pending) {
    return this.acknowledged.has(ticket);
  }
  private resolved = new Set<number | string>();
  readonly pending = new Map<string | number, Pending>();
  readonly threadId: string;
  readonly cwd: string;
  status: Thread['status'];
  turnId?: string;
  operation?: z.infer<typeof turn>['status'];
  goal?: z.infer<typeof goal>;
  readonly commands = new Set<string>();
  private unresolved = new Map<string, z.infer<typeof item>>();
  get unsafe() {
    return this.unresolved.size > 0;
  }
  // Only a completion observed on this connection can nominate a failed turn.
  // Merely loading an old failed conversation must never restart it.
  quotaFailure = false;
  observedStart = false;
  lastStep?: string;
  lastActivity = Date.now();
  lastKind?: string;
  questionId?: string;
  outcome?: Outcome;
  constructor(
    readonly scope: Scope,
    thread: Thread,
  ) {
    this.threadId = thread.id;
    rememberTitle(this, thread.name);
    this.cwd = thread.cwd;
    this.status = thread.status;
    const last = thread.turns?.at(-1);
    if (last) {
      this.turnId = last.id;
      this.operation = last.status;
      if (last.status === 'completed' || last.status === 'inProgress')
        for (const i of last.items ?? []) this.observeItem(i);
    }
  }
  get waiting() {
    return !!(this.questionId || this.pending.size || this.status.activeFlags?.length);
  }
  get decision() {
    const phase = this.phase();
    return phase === 'approval' || phase === 'question' || phase === 'both' ? phase : undefined;
  }
  // Only the exact operation awaiting consent may be cancelled with its turn.
  // An unrelated write or tool call still has to finish first.
  canPauseStep(step: z.infer<typeof item>) {
    if (canResumeStep(step)) return true;
    return (
      step.status === 'inProgress' &&
      !!step.id &&
      [...this.pending.values()].some(
        (p) =>
          p.itemId === step.id &&
          ((p.kind === 'file' && step.type === 'fileChange') ||
            (p.kind === 'input' && step.type === 'dynamicToolCall')),
      )
    );
  }
  get canPause() {
    return [...this.unresolved.values()].every((step) => this.canPauseStep(step));
  }
  private progress?: TaskSummary['progress'];
  private phase(): TaskSummary['phase'] {
    const flags = this.status.activeFlags ?? [];
    const pending = [...this.pending.values()];
    const question =
      this.questionId ||
      flags.includes('waitingOnUserInput') ||
      pending.some((p) => p.kind === 'input');
    const approval = flags.includes('waitingOnApproval') || pending.some((p) => p.kind !== 'input');
    if (question && approval) return 'both';
    if (question) return 'question';
    if (approval) return 'approval';
    if (this.status.type === 'systemError' || this.operation === 'failed') return 'failed';
    if (this.status.type === 'active') return 'running';
    if (
      this.operation === 'interrupted' ||
      (this.goal && !['active', 'complete'].includes(this.goal))
    )
      return 'paused';
    return this.operation === 'completed' ? 'complete' : 'idle';
  }
  summary(): TaskSummary {
    // No prompt, path, routing identifier or command crosses the UI boundary.
    const project = this.cwd.split(/[\\/]/u).filter(Boolean).at(-1)?.slice(0, 128) || '—';
    return { project, phase: this.phase(), progress: this.progress };
  }
  private observeItem(i: z.infer<typeof item>) {
    if (i.id) this.lastStep = i.id;
    this.lastKind = i.type;
    if (i.type === 'commandExecution' && i.id) this.commands.add(i.id);
    const key = JSON.stringify([i.type, i.id]);
    if (!canResumeStep(i))
      this.unresolved.set(key, {
        id: i.id,
        type: i.type,
        status: i.status === 'inProgress' ? i.status : undefined,
      });
    else this.unresolved.delete(key);
    if (i.type === 'agentMessage' && i.questions?.length) {
      this.questionId = i.id;
      if (i.id) rememberQuestion(this, i.id, i.questions);
    }
    if (i.type === 'userMessage') this.questionId = undefined;
  }
  setGoal(value: unknown) {
    this.goal = goal.safeParse(value).data;
  }
  private clear(outcome: Outcome) {
    if (this.pending.size || this.questionId) this.outcome = outcome;
    this.pending.clear();
    this.questionId = undefined;
  }
  invalidate() {
    this.clear('cleared');
    this.status = { type: 'notLoaded' };
  }
  expire(now: number) {
    for (const [key, p] of this.pending)
      if (p.deadline !== null && now >= p.deadline) {
        this.resolved.add(key);
        this.pending.delete(key);
        this.outcome = 'expired';
      }
  }
  // A delayed reply must hold the original ticket. Replays on a new connection
  // and identical request IDs in different conversations cannot reuse it.
  canReply(ticket: Pending, scope: Scope, now: number) {
    this.expire(now);
    return (
      this.status.type === 'active' &&
      ticket.instance === scope.instance &&
      ticket.account === scope.account &&
      ticket.workspace === scope.workspace &&
      ticket.threadId === this.threadId &&
      ticket.cwd === this.cwd &&
      ticket.turnId === this.turnId &&
      this.operation === 'inProgress' &&
      this.pending.get(ticket.requestId) === ticket
    );
  }
  apply(raw: unknown, now = Date.now()) {
    const e = eventSchema.safeParse(raw).data;
    if (!e || e.params.threadId !== this.threadId) return;
    const p = e.params;
    if (e.method === 'turn/started' || p.turnId === this.turnId) this.lastActivity = now;
    const source = (raw as { params: Record<string, unknown> }).params;
    if (e.method === 'thread/status/changed' && p.status) {
      this.status = p.status;
      if (p.status.type === 'systemError' || p.status.type === 'notLoaded') this.clear('cleared');
      else if (p.status.type === 'idle') this.pending.clear();
    } else if (e.method === 'thread/goal/updated' && p.goal) this.goal = p.goal.status;
    else if (e.method === 'thread/goal/cleared') this.goal = undefined;
    else if (e.method === 'turn/started' && p.turn) {
      if (this.turnId !== p.turn.id)
        this.clear(
          this.questionId && p.turn.items?.some((i) => i.type === 'userMessage')
            ? 'answered'
            : 'cleared',
        );
      if (this.turnId !== p.turn.id) {
        this.quotaFailure = false;
        this.resolved.clear();
        this.unresolved.clear();
        this.commands.clear();
        this.lastStep = undefined;
        this.lastKind = undefined;
        this.progress = undefined;
      }
      this.observedStart = true;
      this.turnId = p.turn.id;
      this.operation = p.turn.status;
    } else if (e.method === 'turn/completed' && p.turn?.id === this.turnId && p.turn) {
      this.operation = p.turn.status;
      this.quotaFailure = isQuotaFailure(p.turn);
      // Some command IDs are first reported in the final interrupted turn.
      if (this.operation === 'interrupted') {
        for (const item of p.turn.items ?? [])
          if (item.type === 'commandExecution' && item.id) this.commands.add(item.id);
      }
      if (this.operation !== 'completed')
        this.clear(this.operation === 'interrupted' ? 'interrupted' : 'cleared');
      else {
        this.pending.clear();
        for (const i of p.turn.items ?? []) this.observeItem(i);
      }
    } else if (e.method === 'serverRequest/resolved' && p.requestId !== undefined) {
      const ticket = this.pending.get(p.requestId);
      if (ticket) this.acknowledged.add(ticket);
      this.resolved.add(p.requestId);
      if (this.pending.delete(p.requestId)) this.outcome = 'cleared';
    } else if (p.turnId && p.turnId === this.turnId) {
      if (e.method === 'turn/plan/updated' && this.operation === 'inProgress') {
        const plan = turnPlan.safeParse(source.plan).data;
        this.progress = plan?.length
          ? { done: plan.filter((step) => step.status === 'completed').length, total: plan.length }
          : undefined;
        return;
      }
      if (e.method === 'item/started' && p.item) {
        this.observeItem(p.item);
        if (p.item.type === 'fileChange' && p.item.id)
          rememberPatch(this, p.item.id, (source.item as Record<string, unknown>).changes);
      }
      if (e.method === 'item/fileChange/patchUpdated' && p.itemId) {
        // Revoke the old offer and its summary. The desktop still needs to resolve the request.
        for (const [id, ticket] of this.pending)
          if (ticket.kind === 'file' && ticket.itemId === p.itemId)
            this.pending.set(id, { ...ticket });
        rememberPatch(this, p.itemId, source.changes);
      }
      if (e.method === 'item/completed' && p.item) {
        if (p.item.type === 'userMessage' && this.questionId) this.outcome = 'answered';
        this.observeItem(p.item);
      }
      const kind = methods.get(e.method);
      if (
        kind &&
        p.itemId &&
        e.id !== undefined &&
        this.operation === 'inProgress' &&
        !this.resolved.has(e.id)
      ) {
        const existing = this.pending.get(e.id);
        if (existing) {
          if (existing.itemId !== p.itemId || existing.kind !== kind) {
            this.pending.delete(e.id);
            this.resolved.add(e.id);
          }
          return;
        }
        const ticket: Pending = {
          ...this.scope,
          threadId: this.threadId,
          cwd: this.cwd,
          turnId: p.turnId,
          itemId: p.itemId,
          requestId: e.id,
          kind,
          deadline:
            p.autoResolutionMs == null
              ? null
              : Math.min(now, p.startedAtMs ?? now) + p.autoResolutionMs,
        };
        this.pending.set(e.id, ticket);
        rememberTicket(this, ticket, source);
      }
    }
  }
}
