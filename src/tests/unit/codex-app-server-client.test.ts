import { EventEmitter } from 'events';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CodexAppServerClient } from '@/codex/codexAppServerClient';

afterEach(() => {
  vi.useRealTimers();
});

function emitAppServerMessage(client: CodexAppServerClient, payload: unknown) {
  (
    client as unknown as {
      handleMessage: (line: string) => void;
    }
  ).handleMessage(JSON.stringify(payload));
}

describe('CodexAppServerClient login completion', () => {
  it('resolves login completion when the notification arrives before waiting starts', async () => {
    const client = new CodexAppServerClient('/usr/bin/codex');

    emitAppServerMessage(client, {
      method: 'account/login/completed',
      params: {
        loginId: 'login-1',
        success: true,
      },
    });

    await expect(client.waitForChatGptLoginCompletion('login-1')).resolves.toBeUndefined();
  });

  it('rejects cached failed login completion notifications', async () => {
    const client = new CodexAppServerClient('/usr/bin/codex');

    emitAppServerMessage(client, {
      method: 'account/login/completed',
      params: {
        loginId: 'login-2',
        success: false,
        error: 'CODEX_LOGIN_FAILED',
      },
    });

    await expect(client.waitForChatGptLoginCompletion('login-2')).rejects.toThrow(
      'CODEX_LOGIN_FAILED',
    );
  });

  it('resolves an already pending login completion waiter', async () => {
    const client = new CodexAppServerClient('/usr/bin/codex');
    const waitPromise = client.waitForChatGptLoginCompletion('login-3');

    emitAppServerMessage(client, {
      method: 'account/login/completed',
      params: {
        loginId: 'login-3',
        success: true,
      },
    });

    await expect(waitPromise).resolves.toBeUndefined();
  });

  it('still supports explicit login completion timeouts for narrow callers', async () => {
    vi.useFakeTimers();
    const client = new CodexAppServerClient('/usr/bin/codex');
    const waitPromise = client.waitForChatGptLoginCompletion('login-4', 1000);
    waitPromise.catch(() => undefined);

    await vi.advanceTimersByTimeAsync(1000);

    await expect(waitPromise).rejects.toThrow('CODEX_LOGIN_TIMEOUT');
  });
});

describe('CodexAppServerClient snapshot refresh', () => {
  it('passes refreshToken=true to account/read when a managed auth refresh is requested', async () => {
    const client = new CodexAppServerClient('/usr/bin/codex');
    const requests: Array<{ method: string; params: unknown }> = [];
    const testClient = client as unknown as {
      start: () => Promise<void>;
      ensureInitialized: () => Promise<void>;
      request: (method: string, params: unknown) => Promise<unknown>;
    };

    testClient.start = vi.fn().mockResolvedValue(undefined);
    testClient.ensureInitialized = vi.fn().mockResolvedValue(undefined);
    testClient.request = vi.fn(async (method: string, params: unknown) => {
      requests.push({ method, params });
      if (method === 'account/read') {
        return {
          account: {
            type: 'chatgpt',
            email: 'codex@example.com',
            planType: 'plus',
          },
          requiresOpenaiAuth: true,
        };
      }
      if (method === 'getAuthStatus') {
        return {
          authMethod: 'chatgpt',
          authToken: null,
          requiresOpenaiAuth: true,
        };
      }
      if (method === 'config/read') {
        return { config: null };
      }
      if (method === 'account/rateLimits/read') {
        return { rateLimits: null };
      }
      return null;
    });

    await client.collectSnapshot({ refreshToken: true });

    expect(requests).toContainEqual({
      method: 'account/read',
      params: { refreshToken: true },
    });
  });

  it('retries account/read with refreshToken=true when the plain read fails, and recovers', async () => {
    const client = new CodexAppServerClient('/usr/bin/codex');
    const requests: Array<{ method: string; params: unknown }> = [];
    const testClient = client as unknown as {
      start: () => Promise<void>;
      ensureInitialized: () => Promise<void>;
      request: (method: string, params: unknown) => Promise<unknown>;
    };

    testClient.start = vi.fn().mockResolvedValue(undefined);
    testClient.ensureInitialized = vi.fn().mockResolvedValue(undefined);
    testClient.request = vi.fn(async (method: string, params: unknown) => {
      requests.push({ method, params });
      if (method === 'account/read') {
        if ((params as { refreshToken?: boolean } | undefined)?.refreshToken !== true) {
          throw new Error('Request timed out after 8000ms');
        }
        return {
          account: { type: 'chatgpt', email: 'codex@example.com', planType: 'plus' },
          requiresOpenaiAuth: true,
        };
      }
      if (method === 'getAuthStatus') {
        return { authMethod: 'chatgpt', authToken: null, requiresOpenaiAuth: true };
      }
      if (method === 'config/read') {
        return { config: null };
      }
      if (method === 'account/rateLimits/read') {
        return { rateLimits: null };
      }
      return null;
    });

    const snapshot = await client.collectSnapshot({ refreshToken: false });

    expect(requests.filter((request) => request.method === 'account/read')).toEqual([
      { method: 'account/read', params: { refreshToken: false } },
      { method: 'account/read', params: { refreshToken: true } },
    ]);
    expect(snapshot.authError).toBeNull();
    expect(snapshot.account?.account?.email).toBe('codex@example.com');
  });

  it('keeps a non-null authError when account/read fails even after the refresh retry', async () => {
    const client = new CodexAppServerClient('/usr/bin/codex');
    const testClient = client as unknown as {
      start: () => Promise<void>;
      ensureInitialized: () => Promise<void>;
      request: (method: string, params: unknown) => Promise<unknown>;
    };

    testClient.start = vi.fn().mockResolvedValue(undefined);
    testClient.ensureInitialized = vi.fn().mockResolvedValue(undefined);
    testClient.request = vi.fn(async (method: string) => {
      if (method === 'account/read') {
        throw new Error('Request timed out after 8000ms');
      }
      if (method === 'getAuthStatus') {
        return { authMethod: 'chatgpt', authToken: null, requiresOpenaiAuth: true };
      }
      if (method === 'config/read') {
        return { config: null };
      }
      if (method === 'account/rateLimits/read') {
        return { rateLimits: null };
      }
      return null;
    });

    const snapshot = await client.collectSnapshot({ refreshToken: false });

    expect(snapshot.authError).toBe('Request timed out after 8000ms');
    expect(snapshot.account).toBeNull();
  });

  it('reads rate limits without touching account or auth endpoints in quota-only mode', async () => {
    const client = new CodexAppServerClient('/usr/bin/codex');
    const requests: Array<{ method: string; params: unknown }> = [];
    const testClient = client as unknown as {
      start: () => Promise<void>;
      ensureInitialized: () => Promise<void>;
      request: (method: string, params: unknown) => Promise<unknown>;
      dispose: () => Promise<void>;
    };

    testClient.start = vi.fn().mockResolvedValue(undefined);
    testClient.ensureInitialized = vi.fn().mockResolvedValue(undefined);
    testClient.dispose = vi.fn().mockResolvedValue(undefined);
    testClient.request = vi.fn(async (method: string, params: unknown) => {
      requests.push({ method, params });
      return {
        rateLimits: {
          planType: 'plus',
          primary: {
            usedPercent: 12,
            resetsAt: null,
            windowDurationMins: 300,
          },
          secondary: null,
          credits: null,
        },
      };
    });

    const snapshot = await client.collectRateLimitsOnly({ notificationWaitMs: 0 });

    expect(snapshot.rateLimits?.rateLimits.primary?.usedPercent).toBe(12);
    expect(requests).toEqual([
      {
        method: 'account/rateLimits/read',
        params: undefined,
      },
    ]);
    expect(requests.some((request) => request.method === 'account/read')).toBe(false);
    expect(requests.some((request) => request.method === 'getAuthStatus')).toBe(false);
  });
});

describe('CodexAppServerClient disposal', () => {
  it('force kills a Codex app-server child when graceful shutdown stalls', async () => {
    vi.useFakeTimers();
    const client = new CodexAppServerClient('/usr/bin/codex');
    const child = new EventEmitter() as EventEmitter & {
      stdin: { end: ReturnType<typeof vi.fn> };
      killed: boolean;
      exitCode: number | null;
      signalCode: NodeJS.Signals | null;
      kill: ReturnType<typeof vi.fn>;
    };

    child.stdin = { end: vi.fn() };
    child.killed = false;
    child.exitCode = null;
    child.signalCode = null;
    child.kill = vi.fn((signal?: NodeJS.Signals) => {
      if (signal === 'SIGKILL') {
        child.signalCode = 'SIGKILL';
        child.emit('exit', null, 'SIGKILL');
      }
      return true;
    });

    (
      client as unknown as {
        child: typeof child;
        initialized: boolean;
      }
    ).child = child;

    const disposePromise = client.dispose();
    await vi.advanceTimersByTimeAsync(1500);
    await disposePromise;

    expect(child.stdin.end).toHaveBeenCalledTimes(1);
    expect(child.kill).toHaveBeenCalledWith('SIGTERM');
    expect(child.kill).toHaveBeenCalledWith('SIGKILL');
  });

  it('retains an unconfirmed child for strict shutdown verification and retry', async () => {
    vi.useFakeTimers();
    const client = new CodexAppServerClient('/usr/bin/codex');
    const child = Object.assign(new EventEmitter(), {
      stdin: { end: vi.fn() },
      killed: false,
      exitCode: null as number | null,
      signalCode: null as NodeJS.Signals | null,
      kill: vi.fn(() => false),
    });
    (client as unknown as { child: typeof child }).child = child;
    const ordinary = client.dispose();
    await vi.advanceTimersByTimeAsync(2_000);
    await ordinary;
    const strict = client.dispose({ requireExit: true });
    const rejected = expect(strict).rejects.toThrow('CODEX_CLIENT_SHUTDOWN_FAILED');
    await vi.advanceTimersByTimeAsync(2_000);
    await rejected;
    expect(child.kill).toHaveBeenCalledTimes(4);
    expect(child.listenerCount('exit')).toBe(0);
    child.exitCode = 0;
    child.emit('exit', 0);
    await expect(client.dispose({ requireExit: true })).resolves.toBeUndefined();
  });
});
