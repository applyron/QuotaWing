import packageMetadata from '../../package.json';
import { spawn } from 'child_process';
import type { ChildProcessWithoutNullStreams, SpawnOptionsWithoutStdio } from 'child_process';
import os from 'os';
import path from 'path';
import readline from 'readline';
import { logger } from '../utils/logger';
import {
  registerOwnedCodexAppServerProcess,
  unregisterOwnedCodexAppServerProcess,
} from './codexAppServerProcessRegistry';
import {
  hashCodexTraceValue,
  traceCodexDiagnosticEvent,
  type CodexDiagnosticsTraceEvent,
} from './codexDiagnosticsTrace';

type RequestId = string;

interface JsonRpcError {
  code?: number;
  message?: string;
}

interface JsonRpcResponse<T = unknown> {
  id: RequestId | number;
  result?: T;
  error?: JsonRpcError;
}

interface JsonRpcNotification<T = unknown> {
  method: string;
  params?: T;
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  method: string;
  startedAt: number;
  paramsSummary: unknown;
}

interface CodexRequestOptions {
  timeoutMs?: number;
}

interface CodexCollectSnapshotOptions {
  timeoutMs?: number;
  refreshToken?: boolean;
}

interface PendingLoginCompletion {
  resolve: (value: void) => void;
  reject: (error: Error) => void;
}

interface CompletedLoginNotification {
  success: boolean;
  error?: string | null;
}

interface CodexAccountResponse {
  account?: {
    type: 'chatgpt' | 'apiKey';
    email?: string;
    planType?: string;
  } | null;
  requiresOpenaiAuth: boolean;
}

interface CodexRateLimitWindow {
  usedPercent: number;
  resetsAt?: number | null;
  windowDurationMins?: number | null;
}

interface CodexRateLimitSnapshot {
  rateLimitReachedType?: string | null;
  limitId?: string | null;
  limitName?: string | null;
  planType?: string | null;
  primary?: CodexRateLimitWindow | null;
  secondary?: CodexRateLimitWindow | null;
  credits?: {
    hasCredits: boolean;
    unlimited: boolean;
    balance?: string | null;
  } | null;
}

interface CodexRateLimitsResponse {
  ordinaryUsageAllowed?: boolean | null;
  accountId?: string | null;
  rateLimitResetCredits?: { availableCount: number } | null;
  rateLimits: CodexRateLimitSnapshot;
  rateLimitsByLimitId?: Record<string, CodexRateLimitSnapshot> | null;
}

interface CodexAccountUpdatedNotification {
  authMode?: 'chatgpt' | 'apikey' | 'chatgptAuthTokens' | null;
  planType?: string | null;
}

interface CodexRateLimitsUpdatedNotification {
  rateLimits: CodexRateLimitSnapshot;
}

interface CodexAuthStatusResponse {
  authMethod: 'chatgpt' | 'apikey' | 'chatgptAuthTokens' | null;
  authToken: string | null;
  requiresOpenaiAuth: boolean | null;
}

interface CodexConfigReadResponse {
  config?: {
    service_tier?: string | null;
  } | null;
}

interface CodexChatGptLoginStartResult {
  authUrl: string;
  loginId: string;
}

interface CodexChatGptDeviceCodeLoginStartResult {
  verificationUrl: string;
  userCode: string;
  loginId: string;
}

interface CodexLoginResponseApiKey {
  type: 'apiKey';
}

interface CodexLoginResponseChatGpt {
  type: 'chatgpt';
  authUrl: string;
  loginId: string;
}

interface CodexLoginResponseChatGptDeviceCode {
  type: 'chatgptDeviceCode';
  verificationUrl: string;
  userCode: string;
  loginId: string;
}

interface CodexLoginResponseChatGptAuthTokens {
  type: 'chatgptAuthTokens';
}

interface CodexAccountLoginCompletedNotification {
  success: boolean;
  loginId?: string | null;
  error?: string | null;
}

type CodexLoginResponse =
  | CodexLoginResponseApiKey
  | CodexLoginResponseChatGpt
  | CodexLoginResponseChatGptDeviceCode
  | CodexLoginResponseChatGptAuthTokens;

export interface CodexAppServerSnapshot {
  account: CodexAccountResponse | null;
  rateLimits: CodexRateLimitsResponse | null;
  authStatus: CodexAuthStatusResponse | null;
  config: CodexConfigReadResponse | null;
  authMode: 'chatgpt' | 'apikey' | 'chatgptAuthTokens' | null;
  planTypeHint: string | null;
  latestRateLimitsNotification: CodexRateLimitsUpdatedNotification | null;
  authError: string | null;
}

export interface CodexRateLimitsOnlySnapshot {
  rateLimits: CodexRateLimitsResponse | null;
  latestRateLimitsNotification: CodexRateLimitsUpdatedNotification | null;
  authError: string | null;
}

interface CodexAppServerClientOptions {
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  spawnCommand?: string;
  spawnArgs?: string[];
}

let nextTraceClientId = 1;

function normalizeTracePath(value: string | null | undefined): string | null {
  if (!value?.trim()) {
    return null;
  }

  return path.resolve(value.trim());
}

function classifyCodexHome(codexHomePath: string | null): string {
  if (!codexHomePath) {
    return 'default-global';
  }

  const normalized = normalizeTracePath(codexHomePath);
  const defaultGlobal = normalizeTracePath(path.join(os.homedir(), '.codex'));
  if (normalized && defaultGlobal && normalized === defaultGlobal) {
    return 'global';
  }

  const baseName = normalized ? path.basename(normalized) : '';
  if (baseName.startsWith('quotawing-')) {
    return 'quotawing-temp';
  }

  return 'custom';
}

function summarizeObjectKeys(value: unknown): unknown {
  if (!value || typeof value !== 'object') {
    return typeof value;
  }

  return {
    type: Array.isArray(value) ? 'array' : 'object',
    keys: Object.keys(value).slice(0, 20),
  };
}

function summarizeRequestParams(method: string, params: unknown): unknown {
  if (!params || typeof params !== 'object') {
    return params ?? null;
  }

  if (method === 'account/read') {
    const value = params as { refreshToken?: unknown };
    return {
      refreshToken: value.refreshToken === true,
    };
  }

  if (method === 'getAuthStatus') {
    const value = params as { includeToken?: unknown; refreshToken?: unknown };
    return {
      includeToken: value.includeToken === true,
      refreshToken: value.refreshToken === true,
    };
  }

  if (method === 'account/login/start') {
    const value = params as { type?: unknown };
    return {
      type: typeof value.type === 'string' ? value.type : null,
    };
  }

  if (method === 'account/login/cancel') {
    const value = params as { loginId?: unknown };
    return {
      loginId: typeof value.loginId === 'string' ? value.loginId : null,
    };
  }

  if (method === 'config/read') {
    const value = params as { includeLayers?: unknown };
    return {
      includeLayers: value.includeLayers === true,
    };
  }

  return summarizeObjectKeys(params);
}

function summarizeResult(method: string, result: unknown): unknown {
  if (!result || typeof result !== 'object') {
    return result ?? null;
  }

  const value = result as Record<string, unknown>;
  if (method === 'account/read') {
    const account = value.account as
      | {
          type?: unknown;
          email?: unknown;
          planType?: unknown;
        }
      | null
      | undefined;
    return {
      hasAccount: Boolean(account),
      accountType: typeof account?.type === 'string' ? account.type : null,
      email: typeof account?.email === 'string' ? account.email : null,
      planType: typeof account?.planType === 'string' ? account.planType : null,
      requiresOpenaiAuth: value.requiresOpenaiAuth === true,
    };
  }

  if (method === 'account/rateLimits/read') {
    const rateLimits = value.rateLimits as
      | {
          primary?: { usedPercent?: unknown } | null;
          secondary?: { usedPercent?: unknown } | null;
        }
      | null
      | undefined;
    const rateLimitsByLimitId = value.rateLimitsByLimitId;
    return {
      hasRateLimits: Boolean(rateLimits),
      primaryUsedPercent:
        typeof rateLimits?.primary?.usedPercent === 'number'
          ? rateLimits.primary.usedPercent
          : null,
      secondaryUsedPercent:
        typeof rateLimits?.secondary?.usedPercent === 'number'
          ? rateLimits.secondary.usedPercent
          : null,
      limitIds:
        rateLimitsByLimitId && typeof rateLimitsByLimitId === 'object'
          ? Object.keys(rateLimitsByLimitId).slice(0, 20)
          : [],
    };
  }

  if (method === 'getAuthStatus') {
    return {
      authMethod: typeof value.authMethod === 'string' ? value.authMethod : null,
      hasAuthToken: typeof value.authToken === 'string' && value.authToken.length > 0,
      requiresOpenaiAuth:
        typeof value.requiresOpenaiAuth === 'boolean' ? value.requiresOpenaiAuth : null,
    };
  }

  if (method === 'config/read') {
    const config = value.config as { service_tier?: unknown } | null | undefined;
    return {
      serviceTier: typeof config?.service_tier === 'string' ? config.service_tier : null,
    };
  }

  if (method === 'account/login/start') {
    return {
      type: typeof value.type === 'string' ? value.type : null,
      loginId: typeof value.loginId === 'string' ? value.loginId : null,
      hasAuthUrl: typeof value.authUrl === 'string' && value.authUrl.length > 0,
      hasVerificationUrl:
        typeof value.verificationUrl === 'string' && value.verificationUrl.length > 0,
      hasUserCode: typeof value.userCode === 'string' && value.userCode.length > 0,
    };
  }

  return summarizeObjectKeys(result);
}

export class CodexAppServerClient {
  private readonly executablePath: string;
  private readonly options: CodexAppServerClientOptions;
  private readonly traceClientId = `codex-app-server-${nextTraceClientId++}`;
  private readonly traceCodexHomePath: string | null;
  private readonly traceCodexHomeKind: string;
  private child: ChildProcessWithoutNullStreams | null = null;
  private readonly retiringChildren = new Set<ChildProcessWithoutNullStreams>();
  private readonly pendingRequests = new Map<RequestId, PendingRequest>();
  private readonly pendingLoginCompletions = new Map<string, PendingLoginCompletion>();
  private readonly completedLoginNotifications = new Map<string, CompletedLoginNotification>();
  private nextRequestId = 1;
  private initialized = false;
  private lastAccountUpdatedNotification: CodexAccountUpdatedNotification | null = null;
  private lastRateLimitsNotification: CodexRateLimitsUpdatedNotification | null = null;

  constructor(executablePath: string, options: CodexAppServerClientOptions = {}) {
    this.executablePath = executablePath;
    this.options = options;
    this.traceCodexHomePath = normalizeTracePath(options.env?.CODEX_HOME);
    this.traceCodexHomeKind = classifyCodexHome(this.traceCodexHomePath);
  }

  private trace(
    event: string,
    payload: Omit<CodexDiagnosticsTraceEvent, 'source' | 'event'>,
  ): void {
    traceCodexDiagnosticEvent({
      source: 'codex-app-server',
      event,
      clientId: this.traceClientId,
      pid: this.child?.pid ?? null,
      codexHomeKind: this.traceCodexHomeKind,
      codexHomePath: this.traceCodexHomePath,
      codexHomeHash: hashCodexTraceValue(this.traceCodexHomePath),
      ...payload,
    });
  }

  async collectSnapshot(
    options: CodexCollectSnapshotOptions | number = {},
  ): Promise<CodexAppServerSnapshot> {
    const timeoutMs = typeof options === 'number' ? options : (options.timeoutMs ?? 8000);
    const refreshToken = typeof options === 'number' ? false : (options.refreshToken ?? false);
    let accountResponse: CodexAccountResponse | null = null;
    let rateLimitsResponse: CodexRateLimitsResponse | null = null;
    let authStatusResponse: CodexAuthStatusResponse | null = null;
    let configReadResponse: CodexConfigReadResponse | null = null;
    let authMode: CodexAccountUpdatedNotification['authMode'] = null;
    let planTypeHint: string | null = null;
    let latestRateLimitsNotification: CodexRateLimitsUpdatedNotification | null = null;
    let authError: string | null = null;

    await this.start();
    await this.ensureInitialized();

    try {
      if (refreshToken) {
        try {
          accountResponse = (await this.request(
            'account/read',
            { refreshToken: true },
            { timeoutMs },
          )) as CodexAccountResponse;
        } catch (error) {
          authError = error instanceof Error ? error.message : String(error);
          logger.warn('Codex app-server account/read failed', error);
        }
      }

      const requestResults = await Promise.allSettled([
        refreshToken
          ? Promise.resolve(accountResponse)
          : this.request('account/read', { refreshToken: false }, { timeoutMs }),
        this.request(
          'getAuthStatus',
          {
            includeToken: false,
            refreshToken: false,
          },
          { timeoutMs },
        ),
        this.request(
          'config/read',
          {
            includeLayers: false,
          },
          { timeoutMs },
        ),
        this.request('account/rateLimits/read', undefined, { timeoutMs }),
      ]);

      const [accountResult, authStatusResult, configReadResult, rateLimitResult] = requestResults;

      if (!refreshToken) {
        if (accountResult.status === 'fulfilled') {
          accountResponse = accountResult.value as CodexAccountResponse;
        } else {
          // A plain account/read failure (timeout, transient network error, or a
          // genuinely expired access token) says nothing about whether the stored
          // refresh_token is still good. Retry once with refreshToken:true before
          // giving up, since that silently fixes the common "access token expired
          // but refresh token is fine" case without demanding a full relogin.
          logger.warn(
            'Codex app-server account/read failed; retrying with a token refresh',
            accountResult.reason,
          );
          try {
            accountResponse = (await this.request(
              'account/read',
              { refreshToken: true },
              { timeoutMs },
            )) as CodexAccountResponse;
          } catch (retryError) {
            authError = retryError instanceof Error ? retryError.message : String(retryError);
            logger.warn('Codex app-server account/read retry with refresh also failed', retryError);
          }
        }
      }

      if (authStatusResult.status === 'fulfilled') {
        authStatusResponse = authStatusResult.value as CodexAuthStatusResponse;
      } else {
        logger.warn('Codex app-server getAuthStatus failed', authStatusResult.reason);
      }

      if (configReadResult.status === 'fulfilled') {
        configReadResponse = configReadResult.value as CodexConfigReadResponse;
      } else {
        logger.warn('Codex app-server config/read failed', configReadResult.reason);
      }

      if (rateLimitResult.status === 'fulfilled') {
        rateLimitsResponse = rateLimitResult.value as CodexRateLimitsResponse;
      } else {
        logger.warn('Codex app-server account/rateLimits/read failed', rateLimitResult.reason);
      }

      await new Promise((resolve) => setTimeout(resolve, 150));

      if (this.lastAccountUpdatedNotification) {
        authMode = this.lastAccountUpdatedNotification.authMode ?? null;
        planTypeHint = this.lastAccountUpdatedNotification.planType ?? null;
      }

      if (this.lastRateLimitsNotification) {
        latestRateLimitsNotification = this.lastRateLimitsNotification;
      }

      return {
        account: accountResponse,
        rateLimits: rateLimitsResponse,
        authStatus: authStatusResponse,
        config: configReadResponse,
        authMode:
          authMode ??
          authStatusResponse?.authMethod ??
          (accountResponse?.account?.type === 'chatgpt'
            ? 'chatgpt'
            : accountResponse?.account?.type === 'apiKey'
              ? 'apikey'
              : null),
        planTypeHint,
        latestRateLimitsNotification,
        authError,
      };
    } finally {
      await this.dispose();
    }
  }

  async collectRateLimitsOnly(
    options: {
      timeoutMs?: number;
      notificationWaitMs?: number;
    } = {},
  ): Promise<CodexRateLimitsOnlySnapshot> {
    const timeoutMs = options.timeoutMs ?? 5000;
    const notificationWaitMs = options.notificationWaitMs ?? 150;
    let rateLimitsResponse: CodexRateLimitsResponse | null = null;
    let authError: string | null = null;

    await this.start();
    await this.ensureInitialized();

    try {
      try {
        rateLimitsResponse = (await this.request('account/rateLimits/read', undefined, {
          timeoutMs,
        })) as CodexRateLimitsResponse;
      } catch (error) {
        authError = error instanceof Error ? error.message : String(error);
        logger.warn('Codex app-server account/rateLimits/read failed', error);
      }

      if (notificationWaitMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, notificationWaitMs));
      }

      return {
        rateLimits: rateLimitsResponse,
        latestRateLimitsNotification: this.lastRateLimitsNotification,
        authError,
      };
    } finally {
      await this.dispose();
    }
  }

  async loginWithChatGpt(options: {
    openUrl: (url: string) => Promise<void> | void;
    timeoutMs?: number;
  }): Promise<void> {
    const result = await this.startChatGptLogin();
    await options.openUrl(result.authUrl);
    await this.waitForChatGptLoginCompletion(result.loginId, options.timeoutMs);
  }

  async startChatGptLogin(): Promise<CodexChatGptLoginStartResult> {
    await this.start();
    await this.ensureInitialized();

    const result = (await this.request('account/login/start', {
      type: 'chatgpt',
    })) as CodexLoginResponse;

    if (result.type !== 'chatgpt') {
      throw new Error(`Unexpected Codex login response type: ${result.type}`);
    }

    return {
      authUrl: result.authUrl,
      loginId: result.loginId,
    };
  }

  async startChatGptDeviceCodeLogin(): Promise<CodexChatGptDeviceCodeLoginStartResult> {
    await this.start();
    await this.ensureInitialized();

    const result = (await this.request('account/login/start', {
      type: 'chatgptDeviceCode',
    })) as CodexLoginResponse;

    if (result.type !== 'chatgptDeviceCode') {
      throw new Error(`Unexpected Codex login response type: ${result.type}`);
    }

    return {
      verificationUrl: result.verificationUrl,
      userCode: result.userCode,
      loginId: result.loginId,
    };
  }

  async cancelChatGptLogin(loginId: string): Promise<void> {
    await this.start();
    await this.ensureInitialized();
    await this.request('account/login/cancel', { loginId });
    this.completedLoginNotifications.delete(loginId);
    const pending = this.pendingLoginCompletions.get(loginId);
    if (pending) {
      this.pendingLoginCompletions.delete(loginId);
      pending.reject(new Error('CODEX_LOGIN_CANCELLED'));
    }
  }

  async waitForChatGptLoginCompletion(loginId: string, timeoutMs?: number): Promise<void> {
    const completed = this.completedLoginNotifications.get(loginId);
    if (completed) {
      this.completedLoginNotifications.delete(loginId);
      if (completed.success) {
        return;
      }

      throw new Error(completed.error || 'CODEX_LOGIN_FAILED');
    }

    await new Promise<void>((resolve, reject) => {
      const timeout =
        typeof timeoutMs === 'number'
          ? setTimeout(() => {
              this.pendingLoginCompletions.delete(loginId);
              reject(new Error('CODEX_LOGIN_TIMEOUT'));
            }, timeoutMs)
          : null;

      this.pendingLoginCompletions.set(loginId, {
        resolve: () => {
          if (timeout) {
            clearTimeout(timeout);
          }
          resolve();
        },
        reject: (error) => {
          if (timeout) {
            clearTimeout(timeout);
          }
          reject(error);
        },
      });
    });
  }

  private async ensureInitialized(): Promise<void> {
    if (this.initialized) {
      return;
    }

    await this.request('initialize', {
      clientInfo: {
        name: packageMetadata.name,
        version: packageMetadata.version,
      },
    });
    this.initialized = true;
  }

  private async start(): Promise<void> {
    if (this.child) {
      return;
    }

    const spawnOptions: SpawnOptionsWithoutStdio = {
      env: {
        ...process.env,
        ...this.options.env,
      },
      cwd: this.options.cwd,
      windowsHide: true,
    };

    const command = this.options.spawnCommand ?? this.executablePath;
    const commandArgs = this.options.spawnArgs ?? ['app-server'];

    const child = spawn(command, commandArgs, {
      ...spawnOptions,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    this.child = child;
    this.trace('spawn', {
      command,
      args: commandArgs,
      cwd: spawnOptions.cwd ?? null,
      envCodexHome: this.traceCodexHomePath,
    });
    registerOwnedCodexAppServerProcess(child.pid);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');

    const stdoutInterface = readline.createInterface({
      input: child.stdout,
      crlfDelay: Infinity,
    });

    stdoutInterface.on('line', (line) => {
      this.handleMessage(line);
    });

    child.stderr.on('data', (chunk) => {
      const text = chunk.toString().trim();
      if (text) {
        this.trace('stderr', {
          text,
        });
        logger.debug('Codex app-server wrote to stderr');
      }
    });

    child.on('exit', (code, signal) => {
      unregisterOwnedCodexAppServerProcess(child.pid);
      const exitMessage = `Codex app-server exited with code=${String(code)} signal=${String(signal)}`;
      this.trace('exit', {
        exitCode: code,
        signal,
        pendingRequests: this.pendingRequests.size,
        pendingLoginCompletions: this.pendingLoginCompletions.size,
      });
      for (const [, pending] of this.pendingRequests) {
        pending.reject(new Error(exitMessage));
      }
      for (const [, pending] of this.pendingLoginCompletions) {
        pending.reject(new Error(exitMessage));
      }
      this.pendingRequests.clear();
      this.pendingLoginCompletions.clear();
      this.completedLoginNotifications.clear();
      stdoutInterface.close();
      this.child = null;
      this.initialized = false;
    });
  }

  private handleMessage(line: string): void {
    if (!line.trim()) {
      return;
    }

    try {
      const payload = JSON.parse(line) as JsonRpcResponse | JsonRpcNotification;
      if ('id' in payload) {
        const requestId = String(payload.id);
        const pending = this.pendingRequests.get(requestId);
        if (!pending) {
          this.trace('response_orphan', {
            requestId,
            hasError: Boolean(payload.error),
          });
          return;
        }

        this.pendingRequests.delete(requestId);
        const durationMs = Date.now() - pending.startedAt;

        if ('error' in payload && payload.error) {
          this.trace('response_error', {
            requestId,
            method: pending.method,
            durationMs,
            errorCode: payload.error.code ?? null,
            errorMessage: payload.error.message ?? null,
          });
          pending.reject(new Error(payload.error.message || 'Unknown Codex app-server error'));
          return;
        }

        this.trace('response', {
          requestId,
          method: pending.method,
          durationMs,
          resultSummary: summarizeResult(pending.method, payload.result),
        });
        pending.resolve(payload.result);
        return;
      }

      if ('method' in payload) {
        this.trace('notification', {
          method: payload.method,
          paramsSummary:
            payload.method === 'account/login/completed'
              ? {
                  loginId:
                    typeof (payload.params as CodexAccountLoginCompletedNotification | null)
                      ?.loginId === 'string'
                      ? (payload.params as CodexAccountLoginCompletedNotification).loginId
                      : null,
                  success:
                    (payload.params as CodexAccountLoginCompletedNotification | null)?.success ===
                    true,
                  error:
                    typeof (payload.params as CodexAccountLoginCompletedNotification | null)
                      ?.error === 'string'
                      ? (payload.params as CodexAccountLoginCompletedNotification).error
                      : null,
                }
              : summarizeObjectKeys(payload.params),
        });
        if (payload.method === 'account/updated') {
          this.lastAccountUpdatedNotification = (payload.params ??
            null) as CodexAccountUpdatedNotification | null;
          return;
        }

        if (payload.method === 'account/rateLimits/updated') {
          this.lastRateLimitsNotification = (payload.params ??
            null) as CodexRateLimitsUpdatedNotification | null;
          return;
        }

        if (payload.method === 'account/login/completed') {
          const params = (payload.params ?? null) as CodexAccountLoginCompletedNotification | null;
          if (!params?.loginId) {
            return;
          }

          const pending = this.pendingLoginCompletions.get(params.loginId);
          if (!pending) {
            this.completedLoginNotifications.set(params.loginId, {
              success: params.success,
              error: params.error ?? null,
            });
            return;
          }

          this.pendingLoginCompletions.delete(params.loginId);
          if (params.success) {
            pending.resolve();
          } else {
            pending.reject(new Error(params.error || 'CODEX_LOGIN_FAILED'));
          }
        }
      }
    } catch (error) {
      this.trace('parse_error', {
        errorMessage: error instanceof Error ? error.message : String(error),
        line,
      });
      logger.warn('Failed to parse Codex app-server message', { error, line });
    }
  }

  private request(
    method: string,
    params: unknown,
    options?: CodexRequestOptions,
  ): Promise<unknown> {
    if (!this.child) {
      return Promise.reject(new Error('Codex app-server process is not running'));
    }

    const id = String(this.nextRequestId++);
    const paramsSummary = summarizeRequestParams(method, params);
    const payload =
      typeof params === 'undefined'
        ? JSON.stringify({ id, method })
        : JSON.stringify({ id, method, params });

    return new Promise((resolve, reject) => {
      const startedAt = Date.now();
      const timeout =
        typeof options?.timeoutMs === 'number'
          ? setTimeout(() => {
              this.pendingRequests.delete(id);
              this.trace('request_timeout', {
                requestId: id,
                method,
                timeoutMs: options.timeoutMs,
                durationMs: Date.now() - startedAt,
                paramsSummary,
              });
              reject(new Error(`Codex app-server request timed out: ${id}`));
            }, options.timeoutMs)
          : null;

      this.trace('request', {
        requestId: id,
        method,
        paramsSummary,
        timeoutMs: options?.timeoutMs ?? null,
      });
      this.pendingRequests.set(id, {
        method,
        startedAt,
        paramsSummary,
        resolve: (value) => {
          if (timeout) {
            clearTimeout(timeout);
          }
          resolve(value);
        },
        reject: (error) => {
          if (timeout) {
            clearTimeout(timeout);
          }
          reject(error);
        },
      });
      this.child?.stdin.write(`${payload}\n`);
    });
  }

  async dispose(options?: { requireExit?: boolean }): Promise<void> {
    if (this.child) {
      this.retiringChildren.add(this.child);
      this.child = null;
      this.initialized = false;
    }
    await Promise.all([...this.retiringChildren].map((child) => this.disposeChild(child, options)));
  }

  private async disposeChild(
    child: ChildProcessWithoutNullStreams,
    options?: { requireExit?: boolean },
  ): Promise<void> {
    this.trace('dispose_start', {
      pid: child.pid ?? null,
    });
    let onExit: () => void = () => undefined;
    const waitForExit = new Promise<void>((resolve) => {
      if (child.exitCode !== null || child.signalCode !== null) {
        resolve();
        return;
      }

      onExit = resolve;
      child.once('exit', onExit);
    });
    const waitWithTimeout = async (milliseconds: number): Promise<boolean> => {
      let timer: NodeJS.Timeout | undefined;
      try {
        return await Promise.race([
          waitForExit.then(() => true),
          new Promise<boolean>((resolve) => {
            timer = setTimeout(() => resolve(false), milliseconds);
          }),
        ]);
      } finally {
        if (timer) clearTimeout(timer);
      }
    };

    try {
      try {
        child.stdin.end();
      } catch {
        // Ignore stdin teardown failures.
      }

      if (!child.killed) {
        child.kill('SIGTERM');
      }

      const exitedAfterTerminate = await waitWithTimeout(1500);

      if (!exitedAfterTerminate && child.exitCode === null && child.signalCode === null) {
        logger.warn('Codex app-server did not exit after SIGTERM; forcing shutdown.');
        this.trace('dispose_force_kill', {
          pid: child.pid ?? null,
        });
        child.kill('SIGKILL');
        await waitWithTimeout(500);
      }
      if (child.exitCode !== null || child.signalCode !== null) {
        this.retiringChildren.delete(child);
      } else if (options?.requireExit) {
        throw new Error('CODEX_CLIENT_SHUTDOWN_FAILED');
      }
    } finally {
      child.removeListener('exit', onExit);
    }
  }
}
