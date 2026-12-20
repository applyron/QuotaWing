import { z } from 'zod';

const ConnectivityStatusSchema = z.enum(['online', 'network_hint_unavailable']);
export type ConnectivityStatus = z.infer<typeof ConnectivityStatusSchema>;

export const ActivityEventCategorySchema = z.enum(['codex', 'operations']);
export type ActivityEventCategory = z.infer<typeof ActivityEventCategorySchema>;

export const ActivityEventOutcomeSchema = z.enum(['success', 'failure', 'info']);
export type ActivityEventOutcome = z.infer<typeof ActivityEventOutcomeSchema>;

export const ActivityEventSchema = z.object({
  id: z.string(),
  occurredAt: z.number(),
  category: ActivityEventCategorySchema,
  action: z.string(),
  target: z.string().nullable(),
  outcome: ActivityEventOutcomeSchema,
  message: z.string(),
  metadata: z.record(z.string(), z.unknown()).nullable(),
});
export type ActivityEvent = z.infer<typeof ActivityEventSchema>;

export const ActivityEventListResultSchema = z.object({
  events: z.array(ActivityEventSchema),
  nextOffset: z.number().nullable(),
  total: z.number(),
});
export type ActivityEventListResult = z.infer<typeof ActivityEventListResultSchema>;
