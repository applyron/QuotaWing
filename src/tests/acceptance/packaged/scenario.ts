import { app } from 'electron';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { WebSocketServer, type WebSocket } from 'ws';
import { z } from 'zod';
import { CodexAccountStore as store } from '../../../codex/codexAccountStore';
import { CodexAccountSwitchCoordinator } from '../../../codex/codexAccountSwitchCoordinator';
import { CodexAdapter } from '../../../codex/codexAdapter';
import { CodexAppServerClient } from '../../../codex/codexAppServerClient';
import { getCodexHomePath, readCodexAuthFile, writeCodexAuthFile } from '../../../codex/codexAuth';
import { readPendingCodexActivation } from '../../../codex/codexAdapter/pendingActivation';
import {
  listPackagedFixtureAccounts,
  isPackagedUiFixtureEnvironment,
} from '../../../codex/packagedE2eFixture';
import { runtimeDirectory } from '../../../codex/desktop/linux';
import { fingerprint } from '../../../codex/desktop/recovery';
import { sharedDesktop } from '../../../codex/desktop/service';
import { DesktopConnection, SessionIndex, readScope } from '../../../codex/desktop/session';
import { BotApi, type Update } from '../../../telegram/api';
import { telegram } from '../../../telegram/service';
import { initialTelegram } from '../../../types/telegram';
import { readArchive, writeArchive } from '../../../protection/archive';
import { checkCredentialStorage } from '../../../utils/security';
import { lock } from './keyring';

const cwd = '/project';
const home = getCodexHomePath();
const user = { id: 20, is_bot: false };
const bot = { id: 30, is_bot: true, username: 'fixture' };
const chat = { id: user.id, type: 'private' };
type Button = { message: number; data: string };

// The production connection speaks JSON-RPC over loopback to a two-thread server.
// Only the server, remote Bot API and OS vault are substitutes.
async function desktop(workspace: string, decisions: unknown[]) {
  const route = '/' + randomBytes(16).toString('hex');
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0, path: route });
  await once(server, 'listening');
  const address = server.address();
  if (typeof address === 'string' || !address) throw Error('No test endpoint');
  let client: WebSocket;
  server.on('connection', (socket) => {
    client = socket;
    socket.on('message', (raw) => {
      const { id, method, params, result } = JSON.parse(raw.toString());
      if (id === undefined) return;
      if (!method) {
        decisions.push({ workspace, id, result });
        socket.send(
          JSON.stringify({
            method: 'serverRequest/resolved',
            params: { threadId: 'task-' + id, requestId: id },
          }),
        );
        return;
      }
      const replies: Record<string, unknown> = {
        initialize: { codexHome: home },
        'account/read': { userId: 'me', account: { type: 'chatgpt' } },
        'account/rateLimits/read': { accountId: workspace },
        'thread/loaded/list': { data: ['task-1', 'task-2'] },
        'thread/goal/get': { goal: null },
      };
      const thread = { id: params?.threadId, cwd, status: { type: 'active' } };
      const value =
        method === 'thread/read' || method === 'thread/resume'
          ? { thread, initialTurnsPage: { data: [{ id: 't', status: 'inProgress', items: [] }] } }
          : replies[method];
      socket.send(JSON.stringify({ id, result: value }));
    });
  });
  let index: SessionIndex | undefined;
  const connection = new DesktopConnection(
    'ws://127.0.0.1:' + address.port + route,
    (event) => index?.notify(event),
    () => {
      index?.close();
      server.close();
    },
    'synthetic',
  );
  try {
    await connection.open(async () => true);
    const scope = await readScope(connection, '0/test/0');
    if (!scope) throw Error('Missing test scope');
    fs.writeFileSync(
      path.join(runtimeDirectory(home), 'identity-test'),
      fingerprint(scope.account, scope.workspace),
      { mode: 0o600 },
    );
    index = new SessionIndex(connection, scope);
    await index.sync();
    if (index.summary().active !== 2) throw Error('Failed to attach both threads');
    Object.assign(sharedDesktop, {
      state: 'connected',
      index,
      installation: {},
      socket: connection,
      instance: scope.instance,
    });
    // Use the same five second session refresh as a connected desktop.
    const timer = setInterval(() => void index?.sync().catch(() => connection.close()), 5000);
    server.once('close', () => clearInterval(timer));
    return () => {
      for (const id of [1, 2])
        client.send(
          JSON.stringify({
            method: 'item/commandExecution/requestApproval',
            id,
            params: {
              threadId: 'task-' + id,
              turnId: 't',
              itemId: 'i',
              cwd,
              kind: 'command',
              command: 'printf TEST_OK',
              environmentId: 'local',
              availableDecisions: ['accept', 'cancel'],
            },
          }),
        );
    };
  } catch (error) {
    connection.close();
    throw error;
  }
}

export async function installScenario() {
  if (
    !isPackagedUiFixtureEnvironment() ||
    process.platform !== 'linux' ||
    home !== path.join(app.getPath('home'), '.codex')
  )
    throw Error('Expected isolated fixture');
  const decisions: unknown[] = [];
  const cards: Button[] = [];
  const retired: number[] = [];
  const inbox: Update[] = [];
  let offline = false;
  let wake: (() => void) | undefined;
  function enqueue(update: Update) {
    inbox.push(update);
    wake?.();
  }
  let sequence = Date.now();
  let probes = 0,
    failAt = 0;
  let prompts: (() => void) | undefined;
  const button = z.object({
    inline_keyboard: z.array(z.array(z.object({ callback_data: z.string() }))),
  });
  BotApi.prototype.call = async (method, body = {}) => {
    if (offline) throw Error('Disconnected');
    switch (method) {
      case 'getMe':
        return bot;
      case 'getWebhookInfo':
        return { url: '' };
      case 'getUpdates':
        if (!inbox.length)
          await new Promise<void>((resolve) => {
            const timeout = setTimeout(resolve, 24000);
            timeout.unref();
            wake = () => {
              clearTimeout(timeout);
              resolve();
            };
          });
        if (offline) throw Error('Disconnected');
        return inbox.splice(0);
      case 'sendMessage': {
        const message = ++sequence;
        if (body.reply_markup)
          cards.push({
            message,
            data: button.parse(body.reply_markup).inline_keyboard[0][0].callback_data,
          });
        return { message_id: message };
      }
      case 'editMessageText':
        retired.push(Number(body.message_id));
        return true;
      case 'answerCallbackQuery':
        return true;
      default:
        throw Error('Unexpected API call');
    }
  };
  CodexAppServerClient.prototype.collectSnapshot = async () => ({
    account: {
      account: ++probes === failAt ? null : { type: 'chatgpt', planType: 'plus' },
      requiresOpenaiAuth: true,
    },
    rateLimits: null,
    authStatus: null,
    config: null,
    authMode: 'chatgpt',
    planTypeHint: 'plus',
    latestRateLimitsNotification: null,
    authError: null,
  });
  const coordinator = CodexAccountSwitchCoordinator.createDefault(new CodexAdapter());
  if (!(await store.listAccounts()).length) {
    for (const accountId of ['a', 'b']) {
      const claims = Buffer.from(
        JSON.stringify({ 'https://api.openai.com/auth': { chatgpt_user_id: 'me' } }),
      ).toString('base64url');
      const authFile = {
        auth_mode: 'chatgpt',
        OPENAI_API_KEY: null,
        last_refresh: null,
        tokens: {
          account_id: accountId,
          id_token: 'fixture.' + claims + '.test',
          access_token: 'access-canary-' + accountId,
          refresh_token: 'refresh-canary-' + accountId,
        },
      };
      await store.upsertAccount({
        accountId,
        email: null,
        authMode: 'chatgpt',
        workspace: null,
        authFile,
        snapshot: listPackagedFixtureAccounts()[0].snapshot,
        makeActive: accountId === 'a',
      });
      if (accountId === 'a') writeCodexAuthFile(authFile);
    }
  }
  await coordinator.initialize();
  const rows = await store.listAccounts();
  const controls = {
    async connect(enabled: boolean) {
      sharedDesktop.setEnabled(false);
      prompts = undefined;
      if (enabled) prompts = await desktop((await store.getActiveAccount())!.accountId, decisions);
    },
    prompt() {
      if (!prompts) throw Error('Disconnected');
      prompts();
    },
    async messaging(enabled: boolean) {
      const state = await telegram.control({ type: 'read' });
      if (!enabled || state.configured)
        return (await telegram.control({ type: enabled ? 'connect' : 'disconnect' })).state;
      const pair = await telegram.control({
        type: 'pair',
        token: '123456:telegram_canary_' + 'x'.repeat(24),
      });
      if (!pair.code) throw Error('Pairing ' + pair.state);
      enqueue({
        update_id: ++sequence,
        message: {
          date: Math.floor(Date.now() / 1000),
          from: user,
          chat,
          message_id: 1,
          text: pair.code,
        },
      });
      for (let i = 0; i < 50 && !(await telegram.control({ type: 'read' })).paired; i++)
        await wait(50);
      return (
        await telegram.control({
          type: 'prefs',
          prefs: { ...initialTelegram, details: true },
        })
      ).state;
    },
    answer({ message, data }: Button) {
      enqueue({
        update_id: ++sequence,
        callback_query: {
          id: String(sequence),
          from: user,
          data,
          message: { message_id: message, from: bot, chat },
        },
      });
    },
    network(available: boolean) {
      offline = !available;
      wake?.();
    },
    async change({
      account,
      transaction,
      fail,
    }: {
      account: string;
      transaction: string;
      fail?: boolean;
    }) {
      failAt = fail ? probes + 2 : 0;
      const row = rows.find((r) => r.accountId === account)!;
      return (await coordinator.switchFromManager(row.id, transaction)).code;
    },
    async locked() {
      lock(true);
      try {
        await checkCredentialStorage();
        return false;
      } catch (error) {
        if (!String(error).includes('ERR_KEYCHAIN_UNAVAILABLE')) throw error;
        // The health probe invalidates any cached key. A locked profile must
        // no longer yield a readable account archive.
        return await store.archiveAccounts().then(
          () => false,
          () => true,
        );
      } finally {
        lock(false);
      }
    },
    async corrupt() {
      const file = path.join(app.getPath('home'), 'corrupt.cax');
      const password = 'archive-canary-1234';
      await writeArchive(file, await store.archiveAccounts(), password);
      const bytes = fs.readFileSync(file);
      bytes[bytes.length - 1] ^= 1;
      fs.writeFileSync(file, bytes);
      return readArchive(file, password).then(
        () => false,
        () => true,
      );
    },
    async state() {
      const records = await store.listAccounts();
      return {
        active: records.filter((r) => r.isActive).map((r) => r.accountId),
        count: records.length,
        live: readCodexAuthFile()?.tokens?.account_id,
        pending: !!(await readPendingCodexActivation()),
        waiting: sharedDesktop.waitingCount(),
        telegram: (await telegram.control({ type: 'read' })).state,
        cards,
        retired,
        decisions,
        probes,
        inbox: inbox.length,
      };
    },
    async verify() {
      return (await store.archiveAccounts()).records.map(
        (r) => r.auth.tokens?.refresh_token === 'refresh-canary-' + r.accountId,
      );
    },
  };
  Object.assign(app, { resilienceFixture: controls });
  return controls;
}
export type Scenario = Awaited<ReturnType<typeof installScenario>>;
