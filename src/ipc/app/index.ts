import {
  appVersion,
  checkCredentialStorage,
  currentPlatfom,
  getServiceHealthSummary,
} from './handlers';
import { os } from '@orpc/server';

export const app = os.router({
  currentPlatfom,
  appVersion,
  getServiceHealthSummary,
  checkCredentialStorage,
});
