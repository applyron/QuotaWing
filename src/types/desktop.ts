import { z } from 'zod';
export const automationStatusSchema = z.object({
  state: z.enum([
    'off',
    'checking',
    'noQuota',
    'waiting',
    'unsafe',
    'unavailable',
    'noTarget',
    'waitingQuota',
    'ready',
    'watching',
    'switching',
    'recovering',
    'done',
    'rollback',
    'review',
    'blocked',
  ]),
  target: z.string().optional(),
  reason: z.enum(['only', 'priority', 'quota', 'reset', 'usage', 'tie']).optional(),
  needsReview: z.boolean(),
});
export type AutomationStatus = z.infer<typeof automationStatusSchema>;
export const taskSummary = z.strictObject({
  project: z.string().max(128),
  progress: z.strictObject({ done: z.int().nonnegative(), total: z.int().positive() }).optional(),
  phase: z.enum([
    'question',
    'approval',
    'both',
    'running',
    'paused',
    'failed',
    'complete',
    'idle',
  ]),
});
export type TaskSummary = z.infer<typeof taskSummary>;

export const DesktopSummarySchema = z.object({
  state: z.enum([
    'disabled',
    'checking',
    'unavailable',
    'ready',
    'external',
    'starting',
    'connected',
    'unverified',
    'failed',
  ]),
  automation: automationStatusSchema.optional(),
  setupIssue: z.boolean().optional(),
  tasks: z.array(taskSummary).optional(),
  version: z.string().nullable(),
  active: z.number().int().nonnegative(),
  waiting: z.number().int().nonnegative(),
  loaded: z.number().int().nonnegative(),
});
export type DesktopSummary = z.infer<typeof DesktopSummarySchema>;
export type DesktopState = DesktopSummary['state'];
