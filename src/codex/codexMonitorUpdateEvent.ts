import { z } from 'zod';

export const CODEX_MONITOR_UPDATE_CHANNEL = 'codex-monitor-update';

export const CodexMonitorUpdateEventSchema = z
  .object({
    outcome: z.enum(['refreshed', 'unsupported', 'failed']),
    occurredAt: z.number().finite(),
  })
  .strict();

export type CodexMonitorUpdateEvent = z.infer<typeof CodexMonitorUpdateEventSchema>;
