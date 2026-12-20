import { trCommon } from './common';
import { trDashboard } from './dashboard';
import { trCodex } from './codex';
import { trSettings } from './settings';

export const trTranslation = {
  ...trCommon,
  ...trDashboard,
  ...trCodex,
  ...trSettings,
} as const;
