import { ActivityLogService } from '../../services/ActivityLogService';
import type { ActivityEventCategory } from '../../types/operations';

export async function listActivityEvents(input?: {
  limit?: number;
  offset?: number;
  categories?: ActivityEventCategory[];
}) {
  return ActivityLogService.list(input);
}
