import { beforeEach, describe, expect, it } from 'vitest';
import { ServiceHealthRegistry } from '../../services/ServiceHealthRegistry';

describe('ServiceHealthRegistry', () => {
  beforeEach(() => ServiceHealthRegistry.resetForTesting());

  it('contains only local Codex control-plane service health entries', () => {
    expect(ServiceHealthRegistry.getSummary().services.map((item) => item.id)).toEqual([
      'config',
      'security',
      'codex_monitor',
      'orpc_transport',
    ]);
  });

  it('reports Codex monitor failures', () => {
    ServiceHealthRegistry.markError('codex_monitor', 'Refresh failed.');
    const summary = ServiceHealthRegistry.getSummary();
    expect(summary.hasErrors).toBe(true);
    expect(summary.services.find((item) => item.id === 'codex_monitor')?.message).toBe(
      'Refresh failed.',
    );
  });
});
