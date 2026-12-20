import {
  SERVICE_HEALTH_IDS,
  ServiceHealthStateSchema,
  type ServiceHealthSummary,
} from '../types/dashboard';

// Construct shareable diagnostics from a fixed schema, never from existing log text.
export function diagnostics(health: ServiceHealthSummary, version: string) {
  return JSON.stringify(
    {
      application: 'QuotaWing',
      version: /^\d+\.\d+\.\d+$/.test(version) ? version : 'unknown',
      platform: process.platform,
      arch: process.arch,
      electron: process.versions.electron,
      node: process.versions.node,
      services: SERVICE_HEALTH_IDS.map((id) => ({
        id,
        state:
          ServiceHealthStateSchema.safeParse(health.services.find((item) => item.id === id)?.state)
            .data ?? 'unknown',
      })),
    },
    null,
    2,
  );
}
