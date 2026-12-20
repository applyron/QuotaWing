import { ipc } from '@/ipc/manager';
import type { ExternalNavigationIntent } from '@/utils/externalNavigation';

export function openDiagnostics() {
  return ipc.client.system.openDiagnostics();
}

export function openExternalUrl(input: { url: string; intent: ExternalNavigationIntent }) {
  return ipc.client.system.openExternalUrl(input);
}
