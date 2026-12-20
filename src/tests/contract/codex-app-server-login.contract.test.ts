import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { resolveCodexExecutable } from './codexExecutable';
import { afterEach, describe, expect, it } from 'vitest';
import { CodexAppServerClient } from '@/codex/codexAppServerClient';
import {
  createCodexLoginBrowserNavigationPolicy,
  isAllowedCodexLoginBrowserNavigation,
} from '@/codex/codexLoginBrowserNavigationPolicy';

const describeContract =
  process.env.QUOTAWING_SKIP_CODEX_CONTRACT === '1' ? describe.skip : describe;

describeContract('Codex app-server login contract', () => {
  let client: CodexAppServerClient | null = null;
  let codexHome: string | null = null;

  afterEach(async () => {
    await client?.dispose();
    client = null;
    if (codexHome) {
      await fsp.rm(codexHome, { recursive: true, force: true });
      codexHome = null;
    }
  });

  it('real account/login/start response remains compatible with browser navigation policy', async () => {
    codexHome = await fsp.mkdtemp(path.join(os.tmpdir(), 'quotawing-contract-'));
    client = new CodexAppServerClient(resolveCodexExecutable(), {
      env: {
        ...process.env,
        CODEX_HOME: codexHome,
      },
    });

    const login = await client.startChatGptLogin();
    try {
      const authUrl = new URL(login.authUrl);
      const redirectValue = authUrl.searchParams.get('redirect_uri');

      expect(authUrl.origin).toBe('https://auth.openai.com');
      expect(authUrl.pathname).toBe('/oauth/authorize');
      expect(redirectValue).toBeTruthy();
      expect(login.loginId).toBeTruthy();

      const redirectUrl = new URL(redirectValue ?? '');
      expect(redirectUrl.protocol).toBe('http:');
      expect(['localhost', '127.0.0.1', '[::1]']).toContain(redirectUrl.hostname);
      expect(redirectUrl.pathname).toBe('/auth/callback');

      const policy = createCodexLoginBrowserNavigationPolicy(login.authUrl);
      const completionUrl = new URL('/success?id_token=contract-value', redirectUrl.origin);
      const unexpectedPath = new URL('/unexpected?code=contract-value', redirectUrl.origin);

      expect(isAllowedCodexLoginBrowserNavigation(redirectUrl.toString(), policy)).toBe(true);
      expect(isAllowedCodexLoginBrowserNavigation(completionUrl.toString(), policy)).toBe(true);
      expect(isAllowedCodexLoginBrowserNavigation(unexpectedPath.toString(), policy)).toBe(false);
    } finally {
      await client.cancelChatGptLogin(login.loginId);
    }
  });
});
