import { expect, it } from 'vitest';
import i18n from '../../localization/i18n';
import { activityText } from '../../localization/activity';
import type { ActivityEvent } from '../../types/operations';

const event: ActivityEvent = {
  id: 'sample',
  occurredAt: 12,
  category: 'codex',
  action: 'activate',
  target: 'person@example.invalid (opaque-workspace-id)',
  metadata: {
    accountId: 'account-key',
    workspaceId: 'opaque-workspace-id',
    reasonCode: 'state_uncertain',
  },
  message: 'Codex account activation blocked.',
  outcome: 'failure',
};

it('localizes the same stored switch without exposing transaction or workspace identifiers', () => {
  const tr = activityText(event, i18n.getFixedT('tr'));
  const en = activityText(event, i18n.getFixedT('en'));
  expect(tr.title).toContain('hangi hesabın etkin olduğu doğrulanamadı');
  expect(en.title).toContain('could not be verified');
  expect(tr.account).toBe('person@example.invalid');
  expect(en.account).toBe(tr.account);
  expect(
    activityText({ ...event, target: 'account-key' }, i18n.getFixedT('tr')).account,
  ).toBeUndefined();
});

it('uses localized failure reasons and never falls back to a diagnostic string or a record ID', () => {
  const tr = i18n.getFixedT('tr');
  const login = {
    ...event,
    action: 'login-complete',
    metadata: null,
    target: 'record-id',
    message: 'CODEX_LOGIN_TIMEOUT',
  };
  expect(activityText(login, tr).detail).toBe(tr('codex.errors.loginTimeout'));
  expect(activityText({ ...login, message: 'internal/path' }, tr)).toEqual({
    title: 'Oturum açılamadı.',
  });
  expect(activityText({ ...login, action: 'unrecognized' }, tr)).toEqual({
    title: 'İşlem tamamlanamadı.',
  });
});

it('formats successful bulk refreshes by count', () => {
  const en = i18n.getFixedT('en');
  const text = (count: number) =>
    activityText({ ...event, action: 'refresh-all', outcome: 'success', metadata: { count } }, en)
      .title;
  expect(text(1)).toBe('Refreshed 1 account.');
  expect(text(2)).toBe('Refreshed 2 accounts.');
});
