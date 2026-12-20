import { ipc } from '@/ipc/manager';
import type { ActivityEventCategory, ActivityEventListResult } from '@/types/operations';

export function listActivityEvents(input?: {
  limit?: number;
  offset?: number;
  categories?: ActivityEventCategory[];
}): Promise<ActivityEventListResult> {
  return ipc.client.operations.listActivityEvents(input ?? null);
}
