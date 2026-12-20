import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ root: '', key: '' }));

// Isolate the OS provider; AES-GCM, account store, SQLite and backups are real.
vi.mock('../../codex/codexAdapter/processState', async (original) => ({
  ...(await original<typeof import('../../codex/codexAdapter/processState')>()),
  getExternalGlobalCodexRuntimeState: async () => ({
    isBusy: false,
    inspectionFailed: false,
    blockers: [],
  }),
}));
const collect = vi.hoisted(() => vi.fn());
vi.mock('../../codex/codexAppServerClient', () => ({
  CodexAppServerClient: class {
    collectSnapshot = collect;
  },
}));
vi.mock('electron', () => ({
  dialog: {
    showOpenDialog: async () => ({ filePaths: [path.join(state.root, 'portable.cax')] }),
    showSaveDialog: async () => ({ filePath: path.join(state.root, 'portable.cax') }),
  },
  app: { getPath: () => state.root, getAppPath: () => state.root },
  safeStorage: {
    isAsyncEncryptionAvailable: async () => false,
  },
}));
vi.mock('../../utils/keyringStore', () => ({
  loadKeyringStore: async () => ({
    findCredentials: async () => [],
    getPassword: async () => state.key || null,
    setPassword: async (_service: string, _account: string, key: string) => {
      state.key = key;
    },
  }),
}));
vi.mock('../../utils/paths', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../utils/paths')>()),
  getCodexDbPath: () => path.join(state.root, 'codex.db'),
  getCodexAccountsFallbackPath: () => path.join(state.root, 'codex-accounts.json'),
}));
vi.mock('../../config/managerBrand', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../config/managerBrand')>()),
  getManagerStorageDir: () => state.root,
}));
vi.mock('../../utils/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

beforeEach(() => {
  vi.resetModules();
  state.root = fs.mkdtempSync(path.join(os.tmpdir(), 'quotawing-encrypted-store-'));
  vi.stubEnv('CODEX_HOME', path.join(state.root, 'global'));
  vi.stubEnv('CODEX_CLI_PATH', process.execPath);
  collect.mockReset();
  collect.mockResolvedValue({
    account: { account: { type: 'chatgpt', planType: 'plus', email: null } },
    authError: null,
  });
  state.key = randomBytes(32).toString('hex');
});
afterEach(async () => {
  const { closeCodexStore } = await import('../../codex/codexStore/storage');
  closeCodexStore();
  fs.rmSync(state.root, { recursive: true, force: true });
  vi.unstubAllEnvs();
  state.key = '';
});

describe('OS key protected encrypted account storage contract', () => {
  it('blocks health and new encryption after losing the key for existing accounts', async () => {
    const { getCodexDbConnection } = await import('../../codex/codexStore/storage');
    const { encrypt, checkCredentialStorage } = await import('../../utils/security');
    const db = getCodexDbConnection().raw;
    db.prepare(
      "INSERT INTO codex_accounts (id,account_id,identity_key,encrypted_auth_json,created_at,updated_at) VALUES ('a','a','a',?,1,1)",
    ).run(await encrypt('fixture'));
    state.key = '';
    await expect(checkCredentialStorage()).rejects.toThrow('ERR_KEYCHAIN_UNAVAILABLE');
    await expect(encrypt('next')).rejects.toThrow('ERR_KEYCHAIN_UNAVAILABLE');
    expect(state.key.length).toBe(0);
    state.key = randomBytes(32).toString('hex');
    await expect(checkCredentialStorage()).rejects.toThrow('ERR_CREDENTIAL_KEY_CONFLICT');
    await expect(encrypt('next')).rejects.toThrow('ERR_CREDENTIAL_KEY_CONFLICT');
    state.key = '';
    const unprotectedFile = path.join(state.root, '.mk');
    fs.writeFileSync(unprotectedFile, randomBytes(32).toString('hex'), { mode: 0o600 });
    const before = fs.readFileSync(unprotectedFile);
    await expect(checkCredentialStorage()).rejects.toThrow('ERR_KEYCHAIN_UNAVAILABLE');
    expect(state.key.length).toBe(0);
    expect(fs.existsSync(unprotectedFile) && fs.readFileSync(unprotectedFile).equals(before)).toBe(
      true,
    );
    expect(db.prepare('SELECT count(*) FROM codex_accounts').pluck().get()).toBe(1);
  });

  it('persists a real A to B switch across restart, verifies rollback and recovers a split commit', async () => {
    const { CodexAccountStore: store } = await import('../../codex/codexAccountStore');
    const { CodexAdapter } = await import('../../codex/codexAdapter');
    const { CodexAccountSwitchCoordinator: Coordinator } =
      await import('../../codex/codexAccountSwitchCoordinator');
    const { writeCodexAuthFile, readCodexAuthFile, getCodexAuthFilePath } =
      await import('../../codex/codexAuth');
    const { writePendingCodexActivation, readPendingCodexActivation } =
      await import('../../codex/codexAdapter/pendingActivation');
    const { closeCodexStore } = await import('../../codex/codexStore/storage');
    const add = async (id: string, makeActive: boolean) => {
      const opaque = () => randomBytes(16).toString('hex');
      const authFile = {
        auth_mode: 'chatgpt',
        OPENAI_API_KEY: null,
        last_refresh: null,
        tokens: {
          account_id: id,
          access_token: opaque(),
          refresh_token: opaque(),
          id_token: opaque(),
        },
      };
      const row = await store.upsertAccount({
        accountId: id,
        email: null,
        authMode: 'chatgpt',
        workspace: null,
        authFile,
        snapshot: null,
        makeActive,
      });
      return { row, authFile };
    };
    const a = await add('a', true);
    const b = await add('b', false);
    expect(getCodexAuthFilePath()).toBe(path.join(state.root, 'global', 'auth.json'));
    writeCodexAuthFile(a.authFile);
    const coordinator = Coordinator.createDefault(new CodexAdapter());
    await expect(coordinator.switchFromManager(b.row.id, 'switch-b')).resolves.toEqual({
      code: 'completed',
    });
    closeCodexStore();
    expect((await store.getActiveAccount())?.id).toBe(b.row.id);
    expect(readCodexAuthFile()?.tokens?.account_id).toBe('b');
    expect(fs.readdirSync(path.join(state.root, 'global'))).toEqual(['auth.json']);
    const restarted = Coordinator.createDefault(new CodexAdapter());
    await restarted.initialize();
    const before = collect.mock.calls.length;
    await expect(restarted.switchFromManager(b.row.id, 'switch-b')).resolves.toEqual({
      code: 'completed',
    });
    expect(collect.mock.calls.length).toBe(before);
    collect
      .mockResolvedValueOnce({ account: { account: { type: 'chatgpt', planType: 'plus' } } })
      .mockResolvedValueOnce({ account: { account: null } });
    await expect(restarted.switchFromManager(a.row.id, 'failed-probe')).resolves.toEqual({
      code: 'rolled_back',
    });
    expect(readCodexAuthFile()?.tokens?.account_id).toBe('b');
    expect((await store.getActiveAccount())?.id).toBe(b.row.id);
    expect(await readPendingCodexActivation()).toBeNull();
    await writePendingCodexActivation({
      transactionId: 'split',
      recordId: a.row.id,
      expectedActiveAccountId: b.row.id,
      runtimeId: 'global-local',
      requestedAt: 1,
      coordinationPhase: 'committing',
    });
    writeCodexAuthFile(a.authFile);
    closeCodexStore();
    const recovered = Coordinator.createDefault(new CodexAdapter());
    await recovered.initialize();
    expect(recovered.getSnapshot().state).toBe('recovery_required');
    expect((await store.getActiveAccount())?.id).toBe(b.row.id);
    await expect(recovered.resolveRecovery()).resolves.toMatchObject({
      outcome: 'cleared',
      activeAccountRef: a.row.id,
    });
    expect((await store.getActiveAccount())?.id).toBe(a.row.id);
    expect(readCodexAuthFile()?.tokens?.account_id).toBe('a');
    expect(await readPendingCodexActivation()).toBeNull();
  });

  it('uses fresh IVs and rejects a modified authenticated ciphertext', async () => {
    const { encrypt, decrypt } = await import('../../utils/security');
    const plaintext = randomBytes(32).toString('hex');
    const first = await encrypt(plaintext);
    const second = await encrypt(plaintext);
    expect(first).not.toBe(second);
    expect(first.split(':')[0]).not.toBe(second.split(':')[0]);
    expect(first).not.toContain(plaintext);
    await expect(decrypt(first)).resolves.toBe(plaintext);
    const [iv, tag, ciphertext] = first.split(':');
    const changed = `${ciphertext[0] === '0' ? '1' : '0'}${ciphertext.slice(1)}`;
    await expect(decrypt(`${iv}:${tag}:${changed}`)).rejects.toThrow(
      'ERR_CREDENTIAL_DECRYPT_FAILED',
    );
  });

  it('persists priority and quota drops across an active sync, full refresh and restart', async () => {
    const { CodexAccountStore: store } = await import('../../codex/codexAccountStore');
    const { closeCodexStore } = await import('../../codex/codexStore/storage');
    const snapshot = (usedPercent: number, at: number) => ({
      session: {
        state: 'ready',
        accountType: 'chatgpt',
        authMode: 'chatgpt',
        email: null,
        planType: 'plus',
        requiresOpenaiAuth: true,
        serviceTier: null,
        agentMode: null,
        lastUpdatedAt: at,
      } as const,
      quota: {
        limitId: 'codex',
        limitName: null,
        planType: 'plus',
        credits: null,
        primary: { usedPercent, windowDurationMins: 300, resetsAt: 9000 },
        secondary: null,
      },
      quotaByLimitId: null,
      lastUpdatedAt: at,
    });
    const input = {
      accountId: 'test',
      email: null,
      authMode: 'chatgpt',
      workspace: null,
      makeActive: true,
      authFile: {
        auth_mode: 'chatgpt',
        OPENAI_API_KEY: null,
        last_refresh: null,
        tokens: { account_id: 'test', access_token: 'a', refresh_token: 'r', id_token: 'i' },
      },
    };
    const account = await store.upsertAccount({ ...input, snapshot: snapshot(10, 100) });
    expect(account).toMatchObject({ priority: 0, lastQuotaDropAt: null });
    await store.updateMetadata(account.id, { priority: 1 });
    const sync = (used: number, at: number) =>
      store.updateQuotaSnapshot({
        id: account.id,
        expectedIdentityKey: 'test',
        ...snapshot(used, at),
      });
    expect(await sync(10, 200)).toMatchObject({ lastQuotaDropAt: null });
    expect(await sync(12, 300)).toMatchObject({
      priority: 1,
      lastQuotaDropAt: 300,
      lastRefreshedAt: 100,
    });
    await store.upsertAccount({ ...input, snapshot: snapshot(12, 400) });
    closeCodexStore();
    expect(await store.getAccount(account.id)).toMatchObject({
      priority: 1,
      lastQuotaDropAt: 300,
      isActive: true,
    });
    expect(await store.upsertAccount({ ...input, snapshot: snapshot(15, 500) })).toMatchObject({
      priority: 1,
      lastQuotaDropAt: 500,
    });
    expect(await store.readAuthFile(account.id)).toEqual(input.authFile);

    const { quotaPublisher } = await import('../../codex/desktop/publishQuota');
    const { getCodexHomePath, writeCodexAuthFile } = await import('../../codex/codexAuth');
    expect(getCodexHomePath()).toBe(path.join(state.root, 'global'));
    const claims = Buffer.from(
      JSON.stringify({ 'https://api.openai.com/auth': { chatgpt_user_id: 'me' } }),
    ).toString('base64url');
    writeCodexAuthFile({
      ...input.authFile,
      tokens: { ...input.authFile.tokens, id_token: 'fixture.' + claims + '.fixture' },
    });
    const update = vi.fn();
    const publish = quotaPublisher(update);
    const scope = { instance: 'test', account: 'me', workspace: 'test' };
    await publish({ ...scope, account: 'other' }, snapshot(99, 600), () => true);
    await publish({ ...scope, workspace: 'other' }, snapshot(99, 600), () => true);
    let checks = 0;
    await publish(scope, snapshot(99, 600), () => ++checks === 1);
    expect(update).not.toHaveBeenCalled();
    expect((await store.getAccount(account.id))?.lastQuotaDropAt).toBe(500);
    await publish(scope, snapshot(95, 700), () => true);
    await publish(scope, snapshot(97, 650), () => true);
    expect(update).toHaveBeenCalledTimes(1);
    await store.upsertAccount({ ...input, snapshot: snapshot(20, 650) });
    closeCodexStore();
    expect(await store.getAccount(account.id)).toMatchObject({
      lastQuotaDropAt: 700,
      snapshot: { lastUpdatedAt: 700, quota: { primary: { usedPercent: 95 } } },
    });
  });

  it('keeps only ciphertext in SQLite and verified backup, without exposing auth in the account DTO', async () => {
    const { CodexAccountStore } = await import('../../codex/codexAccountStore');
    const { closeCodexStore } = await import('../../codex/codexStore/storage');
    const { createManagerStateBackup } = await import('../../codex/codexStore/backupManager');
    const { decrypt } = await import('../../utils/security');
    const authFile = {
      auth_mode: 'chatgpt',
      OPENAI_API_KEY: null,
      last_refresh: null,
      tokens: {
        account_id: 'isolated-account',
        access_token: randomBytes(32).toString('hex'),
        refresh_token: randomBytes(32).toString('hex'),
        id_token: randomBytes(32).toString('hex'),
      },
    };
    const account = await CodexAccountStore.upsertAccount({
      accountId: 'isolated-account',
      email: null,
      authMode: 'chatgpt',
      workspace: null,
      authFile,
      snapshot: null,
      makeActive: false,
    });
    await expect(CodexAccountStore.readAuthFile(account.id)).resolves.toEqual(authFile);
    const dto = JSON.stringify(await CodexAccountStore.listAccounts());
    expect(dto).not.toContain('encryptedAuthJson');
    expect(dto).not.toContain('tokens');
    closeCodexStore();
    const databasePath = path.join(state.root, 'codex.db');
    const manifest = createManagerStateBackup({ databasePath, managerRoot: state.root });
    expect(manifest.files.map((file) => file.path)).toEqual(['codex.db']);
    const backupRoot = path.join(state.root, 'backups', manifest.generationId);
    expect(fs.readdirSync(backupRoot).sort()).toEqual(['codex.db', 'manifest.json']);
    const backup = new Database(path.join(backupRoot, 'codex.db'), { readonly: true });
    try {
      const ciphertext = backup
        .prepare('SELECT encrypted_auth_json FROM codex_accounts')
        .pluck()
        .get();
      expect(typeof ciphertext).toBe('string');
      await expect(decrypt(String(ciphertext))).resolves.toBe(JSON.stringify(authFile));
    } finally {
      backup.close();
    }
    for (const secret of Object.values(authFile.tokens).slice(1)) {
      expect(dto).not.toContain(secret);
      expect(fs.readFileSync(databasePath).includes(Buffer.from(secret))).toBe(false);
      expect(fs.readFileSync(path.join(backupRoot, 'codex.db')).includes(Buffer.from(secret))).toBe(
        false,
      );
      expect(fs.readFileSync(path.join(backupRoot, 'manifest.json'), 'utf8')).not.toContain(secret);
    }
    expect(fs.existsSync(path.join(state.root, '.mk'))).toBe(false);
  });
});

async function addFixture(id: string, active = false) {
  const { CodexAccountStore } = await import('../../codex/codexAccountStore');
  return CodexAccountStore.upsertAccount({
    accountId: id,
    authMode: 'chatgpt',
    email: id + '@example.test',
    label: id,
    workspace: null,
    snapshot: null,
    makeActive: active,
    authFile: {
      auth_mode: 'chatgpt',
      OPENAI_API_KEY: null,
      last_refresh: null,
      tokens: {
        account_id: id,
        access_token: 'sensitive-' + id,
        refresh_token: 'refresh-' + id,
        id_token: 'mock-' + id,
      },
    },
  });
}
const password = 'fixture-archive-2026';
it('rejects invalid archives and restores only missing accounts without touching active credentials', async () => {
  const { PortableBackup } = await import('../../protection/backup');
  const { readArchive } = await import('../../protection/archive');
  const { getCodexDbConnection } = await import('../../codex/codexStore/storage');
  const { CodexAccountStore: store } = await import('../../codex/codexAccountStore');
  const service = new PortableBackup();
  const a = await addFixture('active', true);
  const b = await addFixture('second');
  const db = getCodexDbConnection().raw;
  db.prepare("INSERT INTO codex_settings VALUES ('telegram.local',?)").run(
    JSON.stringify({ token: 'excluded-secret' }),
  );
  const file = path.join(state.root, 'portable.cax');
  expect(await service.control({ type: 'export', password })).toMatchObject({
    state: 'ok',
    count: 2,
  });
  const bytes = fs.readFileSync(file);
  for (const raw of [password, 'active@example.test', 'sensitive-active', 'excluded-secret'])
    expect(bytes.includes(raw)).toBe(false);
  expect(JSON.stringify(await readArchive(file, password))).not.toContain('excluded-secret');
  await store.removeAccount(b.id);
  const before = db.prepare('SELECT * FROM codex_accounts').all();
  expect(await service.control({ type: 'export', password })).toMatchObject({ state: 'exists' });
  expect(await service.control({ type: 'preview', password: 'another-password' })).toMatchObject({
    state: 'invalid',
  });
  const damaged = Buffer.from(bytes);
  damaged[40] ^= 1;
  fs.writeFileSync(file, damaged);
  expect(await service.control({ type: 'preview', password })).toMatchObject({ state: 'invalid' });
  expect(db.prepare('SELECT * FROM codex_accounts').all()).toEqual(before);
  fs.writeFileSync(file, bytes);
  const { preview } = await service.control({ type: 'preview', password });
  expect(preview).toMatchObject({ total: 2, additions: 1 });
  expect(preview?.names).toEqual(['second']);
  expect(JSON.stringify(preview)).not.toContain('sensitive-second');
  expect(db.prepare('SELECT * FROM codex_accounts').all()).toEqual(before);
  fs.unlinkSync(file);
  const action = { type: 'restore' as const, ticket: preview!.ticket };
  expect(await service.control(action)).toMatchObject({ state: 'ok', count: 1 });
  expect(await service.control(action)).toMatchObject({ state: 'expired' });
  expect(db.prepare('SELECT * FROM codex_accounts WHERE is_active=1').all()).toEqual(before);
  expect((await store.getActiveAccount())?.id).toBe(a.id);
  const restored = (await store.listAccounts()).find((x) => x.accountId === 'second')!;
  expect((await store.readAuthFile(restored.id))?.tokens?.access_token).toBe('sensitive-second');
  expect(fs.existsSync(path.join(state.root, 'global', 'auth.json'))).toBe(false);
}, 20000);

it('re-encrypts under another vault and rolls back the entire batch on a late conflict', async () => {
  const { PortableBackup } = await import('../../protection/backup');
  const { getCodexDbConnection, closeCodexStore } = await import('../../codex/codexStore/storage');
  const service = new PortableBackup();
  await addFixture('first', true);
  await addFixture('second');
  expect((await service.control({ type: 'export', password })).count).toBe(2);
  const old = getCodexDbConnection()
    .raw.prepare('SELECT encrypted_auth_json FROM codex_accounts')
    .pluck()
    .all();
  closeCodexStore();
  fs.renameSync(path.join(state.root, 'codex.db'), path.join(state.root, 'old.db'));
  state.key = randomBytes(32).toString('hex');
  vi.resetModules();
  const { PortableBackup: Target } = await import('../../protection/backup');
  const { CodexAccountStore: store } = await import('../../codex/codexAccountStore');
  const current = new Target();
  const { preview } = await current.control({ type: 'preview', password });
  expect(preview?.additions).toBe(2);
  const other = await addFixture('second');
  expect((await current.control({ type: 'restore', ticket: preview!.ticket })).state).toBe(
    'failed',
  );
  expect(await store.listAccounts()).toEqual([other]);
  await store.removeAccount(other.id);
  const next = await current.control({ type: 'preview', password });
  expect((await current.control({ type: 'restore', ticket: next.preview!.ticket })).count).toBe(2);
  const db = (await import('../../codex/codexStore/storage')).getCodexDbConnection().raw;
  for (const value of db.prepare('SELECT encrypted_auth_json FROM codex_accounts').pluck().all())
    expect(old).not.toContain(value);
  expect(await store.getActiveAccount()).toBeNull();
  expect((await store.readAuthFile((await store.listAccounts())[0].id))?.tokens?.account_id).toBe(
    'first',
  );
}, 20000);

it('schedules verified archives only when due and prunes only automatic files', async () => {
  const { PortableBackup } = await import('../../protection/backup');
  const service = new PortableBackup();
  await addFixture('first', true);
  expect((await service.control({ type: 'due' })).every).toBe(0);
  const dir = path.join(state.root, 'archives');
  expect(fs.existsSync(dir)).toBe(false);
  const result = await service.control({ type: 'schedule', password, every: 1, keep: 1 });
  expect(result).toMatchObject({ state: 'ok', every: 1, keep: 1, count: 1 });
  expect(fs.readFileSync(path.join(state.root, 'backup-schedule.json'), 'utf8')).not.toContain(
    password,
  );
  const [first] = fs.readdirSync(dir);
  fs.writeFileSync(path.join(dir, 'manual.cax'), 'manual');
  expect((await service.control({ type: 'due' })).last).toEqual(result.last);
  const clock = vi.spyOn(Date, 'now').mockReturnValue(result.last! + 86400001);
  try {
    expect(await service.control({ type: 'due' })).toMatchObject({ state: 'ok', count: 1 });
    expect(fs.readdirSync(dir)).toHaveLength(2);
    expect(fs.readdirSync(dir)).not.toContain(first);
    expect(fs.readFileSync(path.join(dir, 'manual.cax'), 'utf8')).toBe('manual');
    expect((await service.control({ type: 'disable' })).every).toBe(0);
  } finally {
    clock.mockRestore();
    await service.stop();
  }
}, 20000);
