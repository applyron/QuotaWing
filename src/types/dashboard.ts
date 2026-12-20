import { z } from 'zod';

export const SERVICE_HEALTH_IDS = [
  'config',
  'security',
  'codex_monitor',
  'orpc_transport',
] as const;

export type ServiceHealthId = (typeof SERVICE_HEALTH_IDS)[number];

export const ServiceHealthStateSchema = z.enum([
  'idle',
  'starting',
  'ready',
  'error',
  'degraded',
  'unsupported',
]);

export type ServiceHealthState = z.infer<typeof ServiceHealthStateSchema>;

const ServiceHealthItemSchema = z.object({
  id: z.enum(SERVICE_HEALTH_IDS),
  label: z.string(),
  state: ServiceHealthStateSchema,
  message: z.string().nullable(),
  updatedAt: z.number(),
});

export type ServiceHealthItem = z.infer<typeof ServiceHealthItemSchema>;

export const ServiceHealthSummarySchema = z.object({
  services: z.array(ServiceHealthItemSchema),
  hasErrors: z.boolean(),
  updatedAt: z.number().nullable(),
});

export type ServiceHealthSummary = z.infer<typeof ServiceHealthSummarySchema>;
