import { MessageChannel, type MessagePort } from 'node:worker_threads';
import { os, ORPCError } from '@orpc/server';
import { RPCHandler } from '@orpc/server/message-port';
import { z } from 'zod';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IpcRequestLifecycle } from '@/ipc/requestLifecycle';
import { CodexActivationRequests } from '@/codex/codexActivationRequests';
import {
  CodexActivationRequestSchema,
  CodexActivationStatusSchema,
  CodexAccountActivationResultSchema,
} from '@/codex/schemas';
import type { CodexAccountActivationResult } from '@/codex/types';

const ports: MessagePort[] = [];
afterEach(() => {
  ports.splice(0).forEach((port) => port.close());
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetModules();
});

async function connect(
  lifecycle?: IpcRequestLifecycle,
  refresh?: () => Promise<void>,
  activate?: () => Promise<CodexAccountActivationResult>,
) {
  const receivedInputs: unknown[] = [];
  const activations = new CodexActivationRequests();
  const routes = {
    app: {
      appVersion: os.output(z.string()).handler(() => 'contract-version'),
    },
    codex: {
      activateCodexAccount: os
        .input(CodexActivationRequestSchema)
        .output(CodexAccountActivationResultSchema)
        .handler(({ input }) =>
          activations.run(input, async () => {
            receivedInputs.push(input);
            if (!activate) throw new Error('CODEX_ACCOUNT_NOT_FOUND');
            return activate();
          }),
        ),
      getCodexActivationStatus: os
        .input(CodexActivationRequestSchema)
        .output(CodexActivationStatusSchema)
        .handler(({ input }) => activations.observe(input)),
      listCodexAccounts: os.handler(() => [{ accountId: 'synthetic-account', label: 'Contract' }]),
      refreshCodexAccount: os
        .input(z.object({ id: z.string().min(1) }))
        .handler(async ({ input }) => {
          receivedInputs.push(input);
          if (input.id === 'blocked') {
            throw new ORPCError('CODEX_ACCOUNT_STORE_UNAVAILABLE', {
              status: 500,
              message: 'CODEX_ACCOUNT_STORE_UNAVAILABLE',
            });
          }
          await refresh?.();
          return { accountId: input.id, label: 'Updated' };
        }),
    },
    window: {
      closeWindow: os.handler(() => undefined),
    },
    removal: {
      status: os.handler(() => ({
        schemaVersion: 2,
        state: 'preparing',
        mode: 'delete_all',
        dataDeleted: false,
        credentialsDeleted: false,
        dataCleanup: 'not_started',
        restartRequired: true,
        errorCode: null,
      })),
    },
  };
  const middleware = os.middleware(({ path, next }) =>
    lifecycle ? lifecycle.run(path, () => next({})) : next({}),
  );
  const handler = new RPCHandler(os.use(middleware).router(routes));
  let onMessage: ((data: unknown) => void) | null = null;
  const bridge: OrpcClientPortBridge = {
    start: () => port2.start(),
    postMessage: (message) => port2.postMessage(message),
    setOnMessage: (listener) => {
      onMessage = listener;
    },
  };
  const { port1, port2 } = new MessageChannel();
  ports.push(port1, port2);
  port2.on('message', (data: unknown) => onMessage?.(data));
  vi.stubGlobal('window', {
    electron: {
      getOrpcClientPort: () => bridge,
      startOrpcServer: () => {
        port1.start();
        handler.upgrade(port1);
      },
    },
  });
  const { ipc } = await import('@/ipc/manager');
  return { client: ipc.client, receivedInputs };
}

describe('renderer custom IPC client / real ORPC MessagePort contract', () => {
  it('loses an activation reply at the actual client timeout and observes the same admitted transaction', async () => {
    const started = Promise.withResolvers<void>();
    const complete = Promise.withResolvers<CodexAccountActivationResult>();
    const request = { accountId: 'target-wire', transactionId: 'tx-wire' };
    const result: CodexAccountActivationResult = {
      account: {
        id: request.accountId,
        email: null,
        label: null,
        accountId: 'synthetic-wire',
        authMode: null,
        workspace: null,
        isActive: true,
        sortOrder: 1,
        createdAt: 1,
        updatedAt: 2,
        lastRefreshedAt: null,
        snapshot: null,
      },
      transactionId: request.transactionId,
      operationStatus: 'completed',
      reasonCode: 'completed',
      appliedRuntimeId: 'global-local',
      didRestartIde: false,
      deferredUntilIdeRestart: false,
    };
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { client, receivedInputs } = await connect(undefined, undefined, () => {
      started.resolve();
      return complete.promise;
    });
    vi.useFakeTimers();
    const response = client.codex.activateCodexAccount(request);
    const timeout = expect(response).rejects.toThrow('timed out');
    await started.promise;
    await vi.advanceTimersByTimeAsync(60_001);
    await timeout;
    vi.useRealTimers();
    await expect(client.codex.getCodexActivationStatus(request)).resolves.toEqual({
      ...request,
      state: 'pending',
    });
    complete.resolve(result);
    await vi.waitFor(async () => {
      expect(await client.codex.getCodexActivationStatus(request)).toEqual({
        ...request,
        state: 'completed',
        result,
      });
    });
    await expect(client.codex.activateCodexAccount(request)).resolves.toEqual(result);
    expect(receivedInputs).toEqual([request]);
  });
  it('decodes real scalar, object-array and void replies and serializes nested method inputs', async () => {
    const { client, receivedInputs } = await connect();
    await expect(client.app.appVersion()).resolves.toBe('contract-version');
    await expect(client.codex.listCodexAccounts()).resolves.toEqual([
      { accountId: 'synthetic-account', label: 'Contract' },
    ]);
    await expect(client.codex.refreshCodexAccount({ id: 'synthetic-account' })).resolves.toEqual({
      accountId: 'synthetic-account',
      label: 'Updated',
    });
    expect(receivedInputs).toEqual([{ id: 'synthetic-account' }]);
    await expect(client.window.closeWindow()).resolves.toBeUndefined();
  });

  it('rejects actual validation and handler error replies without resolving them as success', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { client, receivedInputs } = await connect();
    await expect(client.codex.refreshCodexAccount({ id: '' })).rejects.toThrow();
    expect(receivedInputs).toEqual([]);
    await expect(client.codex.refreshCodexAccount({ id: 'blocked' })).rejects.toThrow(
      'CODEX_ACCOUNT_STORE_UNAVAILABLE',
    );
    expect(receivedInputs).toEqual([{ id: 'blocked' }]);
    await expect(client.app.appVersion()).resolves.toBe('contract-version');
  });

  it('keeps real removal status readable while closed and lets an admitted request finish', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const lifecycle = new IpcRequestLifecycle();
    const started = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const { client } = await connect(lifecycle, async () => {
      started.resolve();
      await resume.promise;
    });
    const admitted = client.codex.refreshCodexAccount({ id: 'admitted' });
    await started.promise;
    lifecycle.closeAdmission();
    await expect(client.codex.listCodexAccounts()).rejects.toThrow('IPC_APPLICATION_CLOSING');
    await expect(client.removal.status()).resolves.toMatchObject({
      schemaVersion: 2,
      state: 'preparing',
      credentialsDeleted: false,
    });
    let drained = false;
    const draining = lifecycle.drain().then(() => {
      drained = true;
    });
    expect(drained).toBe(false);
    resume.resolve();
    await expect(admitted).resolves.toEqual({ accountId: 'admitted', label: 'Updated' });
    await draining;
    expect(drained).toBe(true);
  });
});
