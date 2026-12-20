import { os } from '@orpc/server';
import { z } from 'zod';
import { ActivityEventCategorySchema, ActivityEventListResultSchema } from '../../types/operations';
import { listActivityEvents } from './handlers';

export const operationsRouter = os.router({
  listActivityEvents: os
    .input(
      z
        .object({
          limit: z.number().int().min(1).max(200).optional(),
          offset: z.number().int().min(0).optional(),
          categories: z.array(ActivityEventCategorySchema).optional(),
        })
        .nullish(),
    )
    .output(ActivityEventListResultSchema)
    .handler(async ({ input }) => {
      return listActivityEvents(input ?? undefined);
    }),
});
