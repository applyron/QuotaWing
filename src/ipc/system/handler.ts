import { controlUpdate } from '../../updates/service';
import { updateCommand, updateView } from '../../types/update';
import path from 'node:path';
import { app } from 'electron';
import { ServiceHealthRegistry } from '../../services/ServiceHealthRegistry';
import { diagnostics } from '../../protection/diagnostics';
import { writePrivateFileAtomically } from '../../utils/privateAtomicFile';
import { portableBackup } from '../../protection/backup';
import { historyStore } from '../../protection/history';
import { backupAction, backupResult, historyAction, historyResult } from '../../types/protection';
import { telegram } from '../../telegram/service';
import { telegramAction, telegramView } from '../../types/telegram';
import { sharedDesktop } from '../../codex/desktop/service';
import { DesktopSummarySchema } from '../../types/desktop';
import { os } from '@orpc/server';
import { z } from 'zod';
import { getManagerStorageDir } from '../../config/managerBrand';
import {
  EXTERNAL_NAVIGATION_INTENTS,
  openExternalWithPolicy,
} from '../../utils/externalNavigation';
import { openPathOrThrow } from '../../utils/openPath';

const accountKeys = z.array(z.string().min(1).max(2048)).max(4096);
const OpenExternalUrlInputSchema = z.object({
  url: z.string().url(),
  intent: z.enum(EXTERNAL_NAVIGATION_INTENTS),
});

export const systemHandler = os.router({
  update: os
    .input(updateCommand)
    .output(updateView)
    .handler(({ input }) => controlUpdate(input)),
  backup: os
    .input(backupAction)
    .output(backupResult)
    .handler(({ input }) => portableBackup.control(input)),
  history: os
    .input(historyAction)
    .output(historyResult)
    .handler(({ input }) => historyStore.control(input)),
  telegram: os
    .input(telegramAction)
    .output(telegramView)
    .handler(({ input }) => telegram.control(input)),
  setRotationExclusions: os
    .input(accountKeys.nullable())
    .output(z.void())
    .handler(({ input }) => {
      const automation = sharedDesktop.automation;
      if (!automation && !__QUOTAWING_E2E_BUILD__) throw Error('AUTOMATION_NOT_READY');
      automation?.setRotationExclusions(input);
    }),
  dismissRecovery: os.output(z.void()).handler(async () => {
    await sharedDesktop.automation?.dismiss();
  }),
  desktopStatus: os.output(DesktopSummarySchema).handler(() => sharedDesktop.summary()),
  launchDesktop: os.output(DesktopSummarySchema).handler(() => sharedDesktop.launch()),
  // Never offer the profile root (which contains the vault and old logs) for sharing.
  openDiagnostics: os.output(z.void()).handler(async () => {
    const report = path.join(getManagerStorageDir(), 'diagnostics.txt');
    writePrivateFileAtomically(
      report,
      diagnostics(ServiceHealthRegistry.getSummary(), app.getVersion()),
    );
    await openPathOrThrow(report, 'diagnostics');
  }),

  openExternalUrl: os
    .input(OpenExternalUrlInputSchema)
    .output(z.void())
    .handler(async ({ input }) => {
      await openExternalWithPolicy(input);
    }),
});
