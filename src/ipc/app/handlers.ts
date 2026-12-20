import { os } from '@orpc/server';
import { APP_DISPLAY_VERSION } from '../../config/appMetadata';
import { ServiceHealthSummarySchema } from '@/types/dashboard';
import { ServiceHealthRegistry } from '@/services/ServiceHealthRegistry';
import { checkCredentialStorage as probeCredentialStorage } from '@/utils/security';
import {
  getPackagedFixtureServiceHealthSummary,
  isPackagedUiFixtureEnvironment,
} from '@/codex/packagedE2eFixture';

export const currentPlatfom = os.handler(() => {
  return process.platform;
});

export const appVersion = os.handler(() => {
  return APP_DISPLAY_VERSION;
});

export const getServiceHealthSummary = os.output(ServiceHealthSummarySchema).handler(() => {
  if (
    typeof __QUOTAWING_E2E_BUILD__ !== 'undefined' &&
    __QUOTAWING_E2E_BUILD__ &&
    isPackagedUiFixtureEnvironment()
  ) {
    return getPackagedFixtureServiceHealthSummary();
  }
  return ServiceHealthRegistry.getSummary();
});

export const checkCredentialStorage = os.output(ServiceHealthSummarySchema).handler(async () => {
  try {
    await probeCredentialStorage();
  } catch {
    // The health registry carries the fail-closed outcome. Returning the
    // summary lets the renderer explain and retry without exposing internals.
  }
  return ServiceHealthRegistry.getSummary();
});
