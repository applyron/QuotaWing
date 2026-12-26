import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import {
  isQuotaFailure,
  canResumeStep,
  pendingQuestion,
  threadSchema,
  type DesktopTask,
} from './tasks';
import type { Rpc } from './session';

const goalSchema = z.object({
  status: z.enum(['active', 'paused', 'blocked', 'complete', 'budgetLimited', 'usageLimited']),
  createdAt: z.number(),
  objective: z.string(),
});
const lastTurn = z.object({ data: threadSchema.shape.turns.unwrap().length(1) });
export const checkpointSchema = z.object({
  quotaFailure: z.literal(true).optional(),
  thread: z.string().min(1),
  project: z.string().min(1),
  turn: z.string().min(1),
  goal: z.string().nullable(),
  goalStatus: goalSchema.shape.status.nullable(),
  step: z.string().nullable(),
  commands: z.array(z.string()).optional(),
  waiting: z.boolean(),
  decision: z.enum(['question', 'approval', 'both']).optional(),
  safe: z.boolean(),
  stage: z.enum(['saved', 'attached', 'activated', 'sent', 'natural', 'review']),
});
type Checkpoint = z.infer<typeof checkpointSchema>;
export const fingerprint = (...values: unknown[]) =>
  createHash('sha256').update(JSON.stringify(values)).digest('hex');
export async function inspectTask(rpc: Rpc, threadId: string) {
  const { thread } = z
    .object({ thread: threadSchema })
    .parse(await rpc.request('thread/read', { threadId, includeTurns: false }));
  if (thread.id !== threadId) throw Error('Unexpected thread');
  const [turn] = lastTurn.parse(
    await rpc.request('thread/turns/list', {
      threadId,
      limit: 1,
      itemsView: 'full',
      sortDirection: 'desc',
    }),
  ).data;
  const { goal } = z
    .object({ goal: goalSchema.nullable() })
    .parse(await rpc.request('thread/goal/get', { threadId }));
  const items = turn.items;
  return {
    thread,
    turn,
    goal,
    data: {
      thread: threadId,
      project: fingerprint(thread.cwd),
      turn: turn.id,
      goal: goal ? fingerprint(goal.createdAt, goal.objective) : null,
      goalStatus: goal?.status ?? null,
      step: items?.at(-1)?.id ?? null,
      waiting: !!thread.status.activeFlags?.length || pendingQuestion(items ?? []),
      safe: !!items?.length && items.every(canResumeStep) && (!goal || goal.status === 'active'),
    },
  };
}
// There is no interrupt/confirmation phase for a turn that already failed.
// Every operation must have terminated before the server can resume it.
function safeFailedTurn(items: Parameters<typeof pendingQuestion>[0] | undefined) {
  return !!items?.length && items.every((i) => canResumeStep(i) && i.status !== 'inProgress');
}
export async function captureTask(rpc: Rpc, task: DesktopTask): Promise<Checkpoint> {
  const { thread, turn, data } = await inspectTask(rpc, task.threadId);
  const decision =
    task.decision ??
    (thread.status.activeFlags?.includes('waitingOnApproval')
      ? 'approval'
      : data.waiting
        ? 'question'
        : undefined);
  if (
    task.quotaFailure &&
    task.operation === 'failed' &&
    isQuotaFailure(turn) &&
    thread.cwd === task.cwd &&
    turn.id === task.turnId &&
    (thread.status.type === 'idle' || thread.status.type === 'systemError')
  ) {
    return {
      ...data,
      quotaFailure: true,
      waiting: !!decision,
      decision,
      safe:
        !task.unsafe &&
        safeFailedTurn(turn.items) &&
        (!data.goalStatus || data.goalStatus === 'usageLimited' || data.goalStatus === 'active'),
      stage: 'saved',
    };
  }
  if (
    thread.cwd !== task.cwd ||
    turn.id !== task.turnId ||
    turn.status !== 'inProgress' ||
    thread.status.type !== 'active' ||
    task.operation !== 'inProgress'
  )
    throw Error('Task changed');
  // Some servers omit all live items until the turn ends. Only a continuously
  // observed turn can use that representation. Verify the saved items after interrupt.
  const observed =
    task.observedStart &&
    turn.items?.length === 0 &&
    (!data.goalStatus || data.goalStatus === 'active');
  return {
    ...data,
    step: data.step ?? task.lastStep ?? null,
    commands: [...task.commands],
    waiting: !!decision,
    decision,
    safe: decision
      ? task.canPause && !!turn.items && turn.items.every((step) => task.canPauseStep(step))
      : (data.safe || observed) && !task.unsafe,
    stage: 'saved',
  };
}
// Other turns may still start commands while the earlier turns are stopping.
// Only accept IDs observed on this exact thread, turn and project.
export function syncInterruptedCommands(record: Checkpoint, task: DesktopTask) {
  if (
    record.thread !== task.threadId ||
    record.turn !== task.turnId ||
    record.project !== fingerprint(task.cwd) ||
    task.unsafe ||
    task.waiting
  )
    return false;
  record.commands = [...new Set([...(record.commands ?? []), ...task.commands])];
  return true;
}
export async function confirmInterruption(rpc: Rpc, record: Checkpoint) {
  const { data, turn, thread } = await inspectTask(rpc, record.thread);
  if (
    turn.status !== 'interrupted' ||
    turn.id !== record.turn ||
    data.goal !== record.goal ||
    data.project !== record.project ||
    thread.status.type !== 'idle' ||
    thread.status.activeFlags?.length
  )
    return false;
  // A question can remain in the transcript after an interruption. Retain
  // the decision for review, never use the transcript as a live RPC ticket.
  if (data.waiting) {
    record.waiting = true;
    record.decision ??= 'question';
  }
  if (record.waiting) return true;
  if (
    !turn.items?.length ||
    !turn.items.every(canResumeStep) ||
    (data.goalStatus && !['active', 'paused'].includes(data.goalStatus))
  )
    return false;
  record.step = data.step;
  return true;
}
// During a command the live history can end at the preceding item.
// After reopening, Codex may append the command with its terminal status.
// Permit only command IDs already seen on this exact turn.
function matchesInterruptedSteps(
  record: Checkpoint,
  items: { id?: string; type: string }[] | undefined,
) {
  if (!items?.length) return false;
  if (!record.step || items.at(-1)?.id === record.step) return true;
  const index = items.findLastIndex((i) => i.id === record.step);
  return (
    index >= 0 &&
    items
      .slice(index + 1)
      .every((i) => i.type === 'commandExecution' && !!i.id && record.commands?.includes(i.id))
  );
}
type Guard = () => boolean;
export async function activatePausedGoal(rpc: Rpc, threadId: string, origin: 'automatic' | 'user') {
  const reply = await rpc.request('thread/goal/set', { threadId, status: 'active', origin });
  return z.object({ goal: z.object({ status: z.literal('active') }) }).safeParse(reply).success;
}
export async function recoverTask(
  rpc: Rpc,
  record: Checkpoint,
  valid: Guard,
  persist: () => void,
  wait: (ms: number) => Promise<void> = delay,
  continued?: (next: string) => void,
) {
  const mark = (stage: Checkpoint['stage']) => {
    record.stage = stage;
    persist();
    return stage;
  };
  if (!record.safe || record.waiting || record.stage !== 'saved' || !valid()) return mark('review');
  // Commit intent before every mutation. A timeout/crash must never replay it.
  const inspect = async () => {
    const state = await inspectTask(rpc, record.thread);
    const { thread, turn, data } = state;
    if (
      !valid() ||
      data.project !== record.project ||
      (thread.status.type === 'systemError' && !record.quotaFailure)
    )
      return 'review' as const;
    if (data.waiting) {
      if (turn.id === record.turn && data.goal === record.goal) {
        record.waiting = true;
        record.decision = thread.status.activeFlags?.includes('waitingOnApproval')
          ? 'approval'
          : 'question';
      }
      return 'review' as const;
    }
    // A naturally completed turn can clear its goal before we observe it.
    if (turn.status === 'completed' || (turn.id !== record.turn && turn.status === 'inProgress')) {
      // Only a goal we activated can transfer a subscription. Opening a
      // different user turn in this conversation must not redirect its output.
      if (
        record.stage === 'activated' &&
        record.goal &&
        record.goal === data.goal &&
        turn.id !== record.turn &&
        !turn.items?.some((item) => item.type === 'userMessage')
      )
        continued?.(turn.id);
      return 'natural' as const;
    }
    if (
      data.goal !== record.goal ||
      turn.id !== record.turn ||
      thread.status.type === 'active' ||
      (record.quotaFailure
        ? !isQuotaFailure(turn) || !safeFailedTurn(turn.items) || data.step !== record.step
        : turn.status !== 'interrupted') ||
      !matchesInterruptedSteps(record, turn.items) ||
      !turn.items?.length ||
      !turn.items.every(canResumeStep) ||
      (data.goalStatus &&
        data.goalStatus !== 'active' &&
        (record.quotaFailure
          ? data.goalStatus !== 'usageLimited' || record.goalStatus !== 'usageLimited'
          : data.goalStatus !== 'paused'))
    )
      return 'review' as const;
    return state;
  };
  const threadId = record.thread;
  await wait(2500);
  let state = await inspect();
  if (typeof state === 'string') return mark(state);
  if (state.thread.status.type === 'notLoaded') {
    mark('attached');
    await rpc.request('thread/resume', { threadId, excludeTurns: true });
    await wait(3000);
    state = await inspect();
    if (typeof state === 'string') return mark(state);
  }
  const idle = (type: string) => type === 'idle' || (record.quotaFailure && type === 'systemError');
  if (!idle(state.thread.status.type)) return mark('review');
  // Activating a limited goal may itself start a turn. Inspect again before
  // sending any empty continuation and never supply user origin on its behalf.
  if (record.quotaFailure && state.goal?.status === 'usageLimited') {
    if (!valid()) return mark('review');
    mark('activated');
    if (!(await activatePausedGoal(rpc, threadId, 'automatic'))) return mark('review');
  } else if (state.goal?.status === 'paused') {
    if (record.goalStatus !== 'active' || !valid()) return mark('review');
    mark('activated');
    await activatePausedGoal(rpc, threadId, 'automatic');
  }
  await wait(3000);
  state = await inspect();
  if (typeof state === 'string') return mark(state);
  if (!valid() || !idle(state.thread.status.type) || (state.goal && state.goal.status !== 'active'))
    return mark('review');
  mark('sent');
  const answer = await rpc.request('turn/start', {
    threadId,
    turnTrigger: 'resume_interrupted_task',
    input: [],
  });
  const result = z.object({ turn: z.object({ id: z.string().min(1) }) }).parse(answer);
  if (result.turn.id === record.turn) throw Error('No new turn');
  if (valid()) continued?.(result.turn.id);
  return record.stage;
}
