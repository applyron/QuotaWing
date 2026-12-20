import { enCommon } from './common';
import { enDashboard } from './dashboard';
import { enCodex } from './codex';
import { enSettings } from './settings';

export const enTranslation = {
  ...enCommon,
  ...enDashboard,
  ...enCodex,
  ...enSettings,
} as const;
