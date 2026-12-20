import type { useTranslation } from 'react-i18next';
import {
  CodexAccountSwitchResultCodeSchema,
  CodexSwitchRecoveryOutcomeSchema,
} from '../codex/schemas';
import type { ActivityEvent } from '../types/operations';
import { getLocalizedErrorMessage } from '../utils/errorMessages';

export const activityActions = new Set([
  'login-start',
  'login-device-code-start',
  'login-complete',
  'add',
  'refresh',
  'refresh-all',
  'activate',
  'switch-recovery',
  'delete',
]);
export const activityFailures = new Set([
  'refresh',
  'refresh-all',
  'activate',
  'switch-recovery',
  'delete',
]);
const prefix = 'settings.operations.activity.';

// Older records contain English messages and sometimes internal IDs instead
// of account labels. Render only known outcomes and human-readable targets.
export function activityText(event: ActivityEvent, t: ReturnType<typeof useTranslation>['t']) {
  const { action, metadata, outcome, target } = event;
  if (event.category !== 'codex' || !activityActions.has(action))
    return { title: t(prefix + 'fallback.' + outcome) };
  const fallbackKey =
    prefix +
    (outcome === 'failure' && activityFailures.has(action) ? 'failures.' : 'actions.') +
    action;
  let title: string | undefined;
  let detail: string | undefined;
  if (action === 'activate') {
    const code = CodexAccountSwitchResultCodeSchema.safeParse(metadata?.reasonCode).data;
    if (code) title = t(prefix + 'switch.' + code);
    if (outcome === 'success' && metadata?.deferredUntilIdeRestart === true)
      detail = t('settings.operations.activity.restart');
  } else if (action === 'switch-recovery') {
    const result = CodexSwitchRecoveryOutcomeSchema.safeParse(metadata?.outcome).data;
    if (result) title = t(prefix + 'recovery.' + result);
  } else if (action === 'refresh-all' && outcome === 'success') {
    const count = metadata?.count;
    if (typeof count === 'number' && Number.isSafeInteger(count) && count >= 0)
      title = t('settings.operations.activity.refreshed', { count });
  }
  if (!title && outcome === 'failure') {
    title = t(fallbackKey);
    const reason = getLocalizedErrorMessage(event.message, t, { fallbackKey });
    if (reason !== title) detail = reason;
  }
  let account: string | undefined;
  if (
    target &&
    metadata?.accountId &&
    target !== 'codex' &&
    target !== metadata.accountId &&
    target !== metadata.workspaceId
  ) {
    const suffix = ' (' + metadata.workspaceId + ')';
    account =
      metadata.workspaceId && target.endsWith(suffix) ? target.slice(0, -suffix.length) : target;
  }
  return { title: title ?? t(fallbackKey), detail, account };
}
