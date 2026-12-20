import { os } from '@orpc/server';
import { z } from 'zod';
import { getRemovalPreparationService } from '@/removal/service';

const RemovalStatusSchema = z.object({
  schemaVersion: z.literal(2),
  state: z.enum(['idle', 'preparing', 'prepared', 'failed']),
  mode: z.enum(['preserve', 'delete_all']).nullable(),
  dataDeleted: z.boolean(),
  credentialsDeleted: z.boolean(),
  dataCleanup: z.enum(['not_started', 'partial', 'complete']),
  restartRequired: z.boolean(),
  errorCode: z
    .enum([
      'confirmation_required',
      'preflight_failed',
      'work_shutdown_failed',
      'credential_delete_failed',
      'cleanup_failed',
      'restart_required',
    ])
    .nullable(),
});

export const removalRouter = os.router({
  status: os.output(RemovalStatusSchema).handler(() => getRemovalPreparationService().getStatus()),
  prepare: os
    .input(
      z.object({
        mode: z.enum(['preserve', 'delete_all']).default('preserve'),
        confirmation: z.string().max(64).optional(),
      }),
    )
    .output(RemovalStatusSchema)
    .handler(({ input }) => getRemovalPreparationService().prepare(input)),
});
