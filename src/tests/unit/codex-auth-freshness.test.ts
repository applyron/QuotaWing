import { describe, expect, it } from 'vitest';

import {
  decideCodexGlobalAuthFreshness,
  shouldRefreshCodexManagedAuth,
  shouldReplaceStoredCodexAuth,
} from '../../codex/codexAuthFreshness';
import type { CodexAuthFile } from '../../codex/types';

function encodeJwtPayload(payload: Record<string, unknown>): string {
  const encodedPayload = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  return `header.${encodedPayload}.signature`;
}

function createAuthFile(
  refreshToken: string,
  lastRefresh: string | null,
  accessToken = `access-${refreshToken}`,
  accountId = 'acct-codex',
): CodexAuthFile {
  return {
    auth_mode: 'chatgpt',
    OPENAI_API_KEY: null,
    tokens: {
      id_token: `id-${refreshToken}`,
      access_token: accessToken,
      refresh_token: refreshToken,
      account_id: accountId,
    },
    last_refresh: lastRefresh,
  };
}

describe('Codex auth freshness guard', () => {
  it('rejects older auth for the same Codex identity', () => {
    expect(
      shouldReplaceStoredCodexAuth({
        existingAuthFile: createAuthFile('new-refresh', '2026-05-31T12:00:00.000Z'),
        nextAuthFile: createAuthFile('old-refresh', '2026-05-31T11:00:00.000Z'),
      }),
    ).toBe(false);
  });

  it('rejects empty auth payloads so a failed refresh cannot erase stored tokens', () => {
    expect(
      shouldReplaceStoredCodexAuth({
        existingAuthFile: createAuthFile('healthy-refresh', '2026-05-31T12:00:00.000Z'),
        nextAuthFile: {
          auth_mode: null,
          OPENAI_API_KEY: null,
          tokens: null,
          last_refresh: null,
        },
      }),
    ).toBe(false);
  });

  it('accepts newer auth for the same Codex identity', () => {
    expect(
      shouldReplaceStoredCodexAuth({
        existingAuthFile: createAuthFile('old-refresh', '2026-05-31T11:00:00.000Z'),
        nextAuthFile: createAuthFile('new-refresh', '2026-05-31T12:00:00.000Z'),
      }),
    ).toBe(true);
  });

  it('uses store freshness metadata when auth payload does not expose token timing', () => {
    expect(
      shouldReplaceStoredCodexAuth({
        existingAuthFile: createAuthFile('old-refresh', null, 'opaque-old-access'),
        nextAuthFile: createAuthFile('new-refresh', null, 'opaque-new-access'),
        existingLastRefreshedAt: Date.parse('2026-05-31T11:00:00.000Z'),
        nextLastRefreshedAt: Date.parse('2026-05-31T12:00:00.000Z'),
      }),
    ).toBe(true);

    expect(
      shouldReplaceStoredCodexAuth({
        existingAuthFile: createAuthFile('new-refresh', null, 'opaque-new-access'),
        nextAuthFile: createAuthFile('old-refresh', null, 'opaque-old-access'),
        existingLastRefreshedAt: Date.parse('2026-05-31T12:00:00.000Z'),
        nextLastRefreshedAt: Date.parse('2026-05-31T11:00:00.000Z'),
      }),
    ).toBe(false);
  });

  it('requests a managed ChatGPT token refresh when the stored auth is stale', () => {
    expect(
      shouldRefreshCodexManagedAuth(createAuthFile('stale-refresh', '2026-05-31T04:00:00.000Z'), {
        now: Date.parse('2026-05-31T12:00:00.000Z'),
      }),
    ).toBe(true);
  });

  it('does not force a managed ChatGPT token refresh for recent auth', () => {
    expect(
      shouldRefreshCodexManagedAuth(createAuthFile('recent-refresh', '2026-05-31T04:01:00.000Z'), {
        now: Date.parse('2026-05-31T12:00:00.000Z'),
      }),
    ).toBe(false);
  });

  it('does not refresh auth with missing last_refresh when the access token expires later', () => {
    expect(
      shouldRefreshCodexManagedAuth(
        createAuthFile(
          'jwt-fresh-refresh',
          null,
          encodeJwtPayload({ exp: Date.parse('2026-05-31T13:00:00.000Z') / 1000 }),
        ),
        {
          now: Date.parse('2026-05-31T12:00:00.000Z'),
        },
      ),
    ).toBe(false);
  });

  it('refreshes auth when the access token is close to expiry', () => {
    expect(
      shouldRefreshCodexManagedAuth(
        createAuthFile(
          'jwt-expiring-refresh',
          '2026-05-31T11:00:00.000Z',
          encodeJwtPayload({ exp: Date.parse('2026-05-31T12:14:00.000Z') / 1000 }),
        ),
        {
          now: Date.parse('2026-05-31T12:00:00.000Z'),
        },
      ),
    ).toBe(true);
  });

  it('does not refresh auth when access token expiry is outside the proactive window', () => {
    expect(
      shouldRefreshCodexManagedAuth(
        createAuthFile(
          'jwt-fresh-window-refresh',
          '2026-05-31T11:00:00.000Z',
          encodeJwtPayload({ exp: Date.parse('2026-05-31T12:16:00.000Z') / 1000 }),
        ),
        {
          now: Date.parse('2026-05-31T12:00:00.000Z'),
        },
      ),
    ).toBe(false);
  });

  it('does not refresh auth with missing last_refresh when token expiry cannot be decoded', () => {
    expect(
      shouldRefreshCodexManagedAuth(createAuthFile('opaque-refresh', null, 'opaque-access'), {
        now: Date.parse('2026-05-31T12:00:00.000Z'),
      }),
    ).toBe(false);
  });

  it('keeps global auth when the same identity has a later access token expiry', () => {
    expect(
      decideCodexGlobalAuthFreshness({
        globalAuthFile: createAuthFile(
          'global-refresh',
          '2026-05-31T11:00:00.000Z',
          encodeJwtPayload({ exp: Date.parse('2026-05-31T14:00:00.000Z') / 1000 }),
        ),
        targetAuthFile: createAuthFile(
          'target-refresh',
          '2026-05-31T12:00:00.000Z',
          encodeJwtPayload({ exp: Date.parse('2026-05-31T13:00:00.000Z') / 1000 }),
        ),
      }),
    ).toBe('keep_global');
  });

  it('writes target auth when the same identity has a later target access token expiry', () => {
    expect(
      decideCodexGlobalAuthFreshness({
        globalAuthFile: createAuthFile(
          'global-refresh',
          '2026-05-31T12:00:00.000Z',
          encodeJwtPayload({ exp: Date.parse('2026-05-31T13:00:00.000Z') / 1000 }),
        ),
        targetAuthFile: createAuthFile(
          'target-refresh',
          '2026-05-31T11:00:00.000Z',
          encodeJwtPayload({ exp: Date.parse('2026-05-31T14:00:00.000Z') / 1000 }),
        ),
      }),
    ).toBe('write_target');
  });

  it('falls back to last_refresh when access token expiry is unavailable', () => {
    expect(
      decideCodexGlobalAuthFreshness({
        globalAuthFile: createAuthFile('global-refresh', '2026-05-31T13:00:00.000Z'),
        targetAuthFile: createAuthFile('target-refresh', '2026-05-31T12:00:00.000Z'),
      }),
    ).toBe('keep_global');

    expect(
      decideCodexGlobalAuthFreshness({
        globalAuthFile: createAuthFile('global-refresh', '2026-05-31T12:00:00.000Z'),
        targetAuthFile: createAuthFile('target-refresh', '2026-05-31T13:00:00.000Z'),
      }),
    ).toBe('write_target');
  });

  it('uses file and store freshness metadata when token timing is unavailable', () => {
    expect(
      decideCodexGlobalAuthFreshness({
        globalAuthFile: createAuthFile('global-refresh', null, 'opaque-global-access'),
        targetAuthFile: createAuthFile('target-refresh', null, 'opaque-target-access'),
        globalMtimeMs: Date.parse('2026-05-31T13:00:00.000Z'),
        targetLastRefreshedAt: Date.parse('2026-05-31T12:00:00.000Z'),
      }),
    ).toBe('keep_global');

    expect(
      decideCodexGlobalAuthFreshness({
        globalAuthFile: createAuthFile('global-refresh', null, 'opaque-global-access'),
        targetAuthFile: createAuthFile('target-refresh', null, 'opaque-target-access'),
        globalMtimeMs: Date.parse('2026-05-31T12:00:00.000Z'),
        targetLastRefreshedAt: Date.parse('2026-05-31T13:00:00.000Z'),
      }),
    ).toBe('write_target');
  });

  it('does not keep global auth for another identity or unusable global auth', () => {
    expect(
      decideCodexGlobalAuthFreshness({
        globalAuthFile: createAuthFile(
          'global-refresh',
          '2026-05-31T13:00:00.000Z',
          'global-access',
          'acct-other',
        ),
        targetAuthFile: createAuthFile('target-refresh', '2026-05-31T12:00:00.000Z'),
      }),
    ).toBe('identity_mismatch');

    expect(
      decideCodexGlobalAuthFreshness({
        globalAuthFile: {
          auth_mode: null,
          OPENAI_API_KEY: null,
          tokens: null,
          last_refresh: null,
        },
        targetAuthFile: createAuthFile('target-refresh', '2026-05-31T12:00:00.000Z'),
      }),
    ).toBe('global_unusable');
  });
});
