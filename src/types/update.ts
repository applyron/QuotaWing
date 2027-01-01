import { z } from 'zod';

export const updateCommand = z.enum(['status', 'check', 'download', 'cancel', 'install']);
export type UpdateCommand = z.infer<typeof updateCommand>;
export const updateView = z.strictObject({
  state: z.enum([
    'idle',
    'checking',
    'current',
    'available',
    'downloading',
    'ready',
    'waitingForAccount',
    'installing',
    'busy',
    'failed',
    'unsupported',
  ]),
  version: z.string().optional(),
  percent: z.int().min(0).max(100).optional(),
});
export type UpdateView = z.infer<typeof updateView>;
