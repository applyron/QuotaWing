import { z } from 'zod';
import type { ThemeMode } from './theme-mode';

const ThemeModeSchema = z
  .enum(['system', 'light', 'dark'])
  .catch('system') satisfies z.ZodType<ThemeMode>;

const automationSchema = z.strictObject({
  autoSwitch: z.boolean(),
  recoverOnRestart: z.boolean(),
});
export type Automation = z.infer<typeof automationSchema>;
export const automationOff: Automation = { autoSwitch: false, recoverOnRestart: false };

export const AppConfigSchema = z.object({
  language: z.string(),
  updates: z.enum(['off', 'notify', 'auto']).optional(),
  theme: ThemeModeSchema,
  auto_startup: z.boolean(),
  automation: automationSchema.catch(automationOff).optional(),
  shared_desktop: z.boolean().optional(),
});

export type AppConfig = z.infer<typeof AppConfigSchema>;

export const DEFAULT_APP_CONFIG: AppConfig = {
  language: 'tr',
  theme: 'system',
  auto_startup: false,
  shared_desktop: true,
};
