import { ipc } from '@/ipc/manager';
import type { RemovalMode, RemovalStatus } from '@/removal/service';

export function getRemovalStatus(): Promise<RemovalStatus> {
  return ipc.client.removal.status();
}

export function prepareForRemoval(input: {
  mode: RemovalMode;
  confirmation?: string;
}): Promise<RemovalStatus> {
  return ipc.client.removal.prepare(input);
}
