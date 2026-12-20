import { z } from 'zod';

export const backupPassword = z
  .string()
  .min(12)
  .max(256)
  .refine((value) => value.trim().length >= 12);
export const keepCount = z.int().min(1).max(30);
export const historyDays = z.union([z.literal(0), z.literal(7), z.literal(30), z.literal(90)]);
export const backupAction = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('export'), password: backupPassword }),
  z.strictObject({ type: z.literal('preview'), password: backupPassword }),
  z.strictObject({ type: z.literal('restore'), ticket: z.uuid() }),
  z.strictObject({
    type: z.literal('schedule'),
    password: backupPassword,
    every: z.union([z.literal(1), z.literal(7)]),
    keep: keepCount,
  }),
  z.strictObject({ type: z.enum(['read', 'disable', 'folder', 'cancel']) }),
]);
export const backupResult = z.object({
  state: z.enum(['ok', 'cancelled', 'empty', 'busy', 'invalid', 'failed', 'expired', 'exists']),
  every: z.number(),
  keep: z.number(),
  last: z.number().nullable(),
  failed: z.boolean(),
  preview: z
    .object({
      ticket: z.uuid(),
      created: z.number(),
      total: z.number(),
      additions: z.number(),
      names: z.array(z.string().max(160)),
    })
    .optional(),
  count: z.number().optional(),
});
export type BackupAction = z.infer<typeof backupAction>;
export type BackupResult = z.infer<typeof backupResult>;
export const historyAction = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('set'), days: historyDays }),
  z.strictObject({ type: z.literal('clear') }),
  z.strictObject({ type: z.literal('read'), id: z.string().min(1).max(512).optional() }),
]);
export const historyResult = z.object({
  days: historyDays,
  rows: z.array(
    z.object({
      daily: z.array(
        z.object({
          date: z.string(),
          drop: z.number(),
          renewals: z.number(),
          peak: z.number().nullable(),
        }),
      ),
      minutes: z.number(),
      day: z.number(),
      week: z.number(),
      renewals: z.number(),
      peak: z.number().nullable(),
      estimate: z.number().nullable(),
    }),
  ),
});
export type HistoryAction = z.infer<typeof historyAction>;
export type HistoryResult = z.infer<typeof historyResult>;
