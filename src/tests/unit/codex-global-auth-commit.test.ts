import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readCodexAuthFile, writeCodexAuthFile } from '@/codex/codexAuth';
import {
  commitCodexGlobalAuthFile,
  getCodexGlobalAuthCommitPaths,
  getCodexAuthFileHash,
  rollbackCodexGlobalAuthCommit,
} from '@/codex/codexGlobalAuthCommit';
import type { CodexAuthFile } from '@/codex/types';

import { commitCodexActivationAuth } from '@/codex/codexAdapter/activationCommit';
import { shouldReplaceStoredCodexAuth } from '@/codex/codexAuthFreshness';

vi.mock('@/codex/codexAuthOperationJournal', () => ({ recordCodexAuthOperation: vi.fn() }));

let tempDir: string;
let authPath: string;

function createAuthFile(prefix: string): CodexAuthFile {
  return {
    auth_mode: 'chatgpt',
    OPENAI_API_KEY: null,
    tokens: {
      account_id: `${prefix}-account`,
      access_token: `${prefix}-access-token`,
      refresh_token: `${prefix}-refresh-token`,
      id_token: `${prefix}-id-token`,
    },
    last_refresh: '2026-06-05T10:00:00.000Z',
  };
}

describe('Codex global auth two-phase commit', () => {
  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'quotawing-global-auth-'));
    authPath = path.join(tempDir, 'auth.json');
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it.each([
    ['member-b', 'workspace-a', true],
    ['member-a', 'workspace-b', true],
    ['member-a', 'workspace-a', false],
    [null, 'workspace-a', false],
  ] as const)(
    'checks freshness within a Team identity (%s, %s)',
    async (user, workspace, distinct) => {
      function session(member: string | null, id: string, expiry: number) {
        const file = createAuthFile('team');
        const jwt = (payload: object) =>
          'header.' + Buffer.from(JSON.stringify(payload)).toString('base64url') + '.sig';
        file.tokens!.access_token = jwt({ exp: expiry });
        file.tokens!.id_token = jwt({
          'https://api.openai.com/auth': {
            chatgpt_user_id: member,
            organizations: [{ id, title: 'Personal' }],
            chatgpt_plan_type: 'team',
          },
        });
        return file;
      }
      const current = session('member-a', 'workspace-a', 2100000003);
      const target = session(user, workspace, 2100000000);
      writeCodexAuthFile(current, authPath);
      const commit = vi.fn(async () => {});
      const activation = commitCodexActivationAuth({
        authFilePath: authPath,
        expectedBeforeAuthFile: current,
        targetAuthFile: target,
        rollbackReason: 'test',
        commit,
        areAuthFilesEquivalent: (left, right) =>
          getCodexAuthFileHash(left) === getCodexAuthFileHash(right),
        isAuthFileForAccount: () => true,
      });
      if (distinct) {
        await activation;
        expect(
          shouldReplaceStoredCodexAuth({ existingAuthFile: target, nextAuthFile: current }),
        ).toBe(false);
      } else {
        await expect(activation).rejects.toThrow('CODEX_GLOBAL_AUTH_STALE_TARGET');
      }
      expect(commit).toHaveBeenCalledTimes(distinct ? 1 : 0);
      expect(readCodexAuthFile(authPath)).toEqual(distinct ? target : current);
    },
  );

  it('does not replace auth.json when staged auth validation fails', () => {
    const currentAuth = createAuthFile('current');
    const targetAuth = createAuthFile('target');
    writeCodexAuthFile(currentAuth, authPath);

    expect(() =>
      commitCodexGlobalAuthFile({
        authFilePath: authPath,
        targetAuthFile: targetAuth,
        validateStagedAuthFile: () => {
          throw new Error('CODEX_GLOBAL_AUTH_IDENTITY_MISMATCH');
        },
      }),
    ).toThrow('CODEX_GLOBAL_AUTH_IDENTITY_MISMATCH');

    expect(readCodexAuthFile(authPath)).toEqual(currentAuth);
    const paths = getCodexGlobalAuthCommitPaths(authPath);
    expect(fs.existsSync(paths.nextPath)).toBe(false);
  });

  it('never leaves a plaintext rollback copy beside global auth', () => {
    writeCodexAuthFile(createAuthFile('previous'), authPath);
    commitCodexGlobalAuthFile({ authFilePath: authPath, targetAuthFile: createAuthFile('target') });
    expect(fs.readdirSync(tempDir)).toEqual(['auth.json']);
  });

  it('never treats unreadable existing auth as a missing file', () => {
    fs.writeFileSync(authPath, 'invalid');
    expect(() =>
      commitCodexGlobalAuthFile({
        authFilePath: authPath,
        targetAuthFile: createAuthFile('target'),
      }),
    ).toThrow('CODEX_GLOBAL_AUTH_UNREADABLE');
    expect(fs.readFileSync(authPath, 'utf8')).toBe('invalid');
  });

  it('rolls back to the previous auth only when the target auth is still current', () => {
    const currentAuth = createAuthFile('current');
    const targetAuth = createAuthFile('target');
    writeCodexAuthFile(currentAuth, authPath);

    const commit = commitCodexGlobalAuthFile({
      authFilePath: authPath,
      targetAuthFile: targetAuth,
    });

    expect(readCodexAuthFile(authPath)).toEqual(targetAuth);
    expect(rollbackCodexGlobalAuthCommit(commit)).toMatchObject({
      status: 'restored_previous',
    });
    expect(readCodexAuthFile(authPath)).toEqual(currentAuth);
  });

  it('skips rollback when an external writer changed auth.json after commit', () => {
    const currentAuth = createAuthFile('current');
    const targetAuth = createAuthFile('target');
    const externalAuth = createAuthFile('external');
    writeCodexAuthFile(currentAuth, authPath);

    const commit = commitCodexGlobalAuthFile({
      authFilePath: authPath,
      targetAuthFile: targetAuth,
    });
    writeCodexAuthFile(externalAuth, authPath);

    expect(rollbackCodexGlobalAuthCommit(commit)).toMatchObject({
      status: 'skipped_external_change',
    });
    expect(readCodexAuthFile(authPath)).toEqual(externalAuth);
  });

  it('cancels commit when auth.json no longer matches the expected before hash', () => {
    const currentAuth = createAuthFile('current');
    const targetAuth = createAuthFile('target');
    writeCodexAuthFile(currentAuth, authPath);

    expect(() =>
      commitCodexGlobalAuthFile({
        authFilePath: authPath,
        targetAuthFile: targetAuth,
        expectedBeforeAuthFile: null,
      }),
    ).toThrow('CODEX_GLOBAL_AUTH_COMMIT_PRECONDITION_FAILED');

    expect(readCodexAuthFile(authPath)).toEqual(currentAuth);
    const paths = getCodexGlobalAuthCommitPaths(authPath);
    expect(fs.existsSync(paths.nextPath)).toBe(false);
  });
});
