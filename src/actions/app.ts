import { ipc } from '@/ipc/manager';
import type { ServiceHealthSummary } from '@/types/dashboard';

export function getPlatform() {
  return ipc.client.app.currentPlatfom();
}

export function getAppVersion() {
  return ipc.client.app.appVersion();
}

export function getServiceHealthSummary(): Promise<ServiceHealthSummary> {
  return ipc.client.app.getServiceHealthSummary();
}

export function checkCredentialStorage(): Promise<ServiceHealthSummary> {
  return ipc.client.app.checkCredentialStorage();
}
