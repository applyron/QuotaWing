import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { dialog } from 'electron';
import { z } from 'zod';
import { getManagerStorageDir } from '../config/managerBrand';
import { CodexAccountStore } from '../codex/codexAccountStore';
import { getCodexIdentityKey } from '../codex/codexIdentity';
import { runWithCodexAuthOperationLock } from '../codex/codexAuthOperationLock';
import { runWithCodexSwitchLock } from '../codex/codexSwitchLock';
import { readPendingCodexActivation } from '../codex/codexAdapter/pendingActivation';
import { decrypt, encrypt } from '../utils/security';
import { writePrivateFileAtomically } from '../utils/privateAtomicFile';
import { openPathOrThrow } from '../utils/openPath';
import { keepCount, type BackupAction, type BackupResult } from '../types/protection';
import { readArchive, writeArchive, type Archive } from './archive';

const schedule = z.strictObject({
  every: z.union([z.literal(1), z.literal(7)]),
  keep: keepCount,
  secret: z.string().min(1),
  last: z.int().nonnegative(),
});
const filters = [{ name: 'QuotaWing', extensions: ['cax'] }];
const namePattern = /^auto-\d{13}-[a-f0-9-]{36}\.cax$/;
const scheduleFile = () => path.join(getManagerStorageDir(), 'backup-schedule.json');
function directory() {
  const root = path.join(getManagerStorageDir(), 'archives');
  fs.mkdirSync(root, { mode: 0o700, recursive: true });
  if (!fs.lstatSync(root).isDirectory()) throw Error('folder');
  return root;
}
function settings() {
  const file = scheduleFile();
  if (!fs.existsSync(file)) return null;
  return schedule.parse(JSON.parse(fs.readFileSync(file, 'utf8')));
}
function locked<T>(work: () => Promise<T>) {
  return runWithCodexAuthOperationLock(
    () =>
      runWithCodexSwitchLock(
        async () => {
          if (await readPendingCodexActivation()) throw Error('pending');
          return work();
        },
        { acquireTimeoutMs: 3000 },
      ),
    { acquireTimeoutMs: 3000 },
  );
}

export class PortableBackup {
  private preview?: { ticket: string; records: Archive['records']; expires: number };
  private timeout?: ReturnType<typeof setTimeout>;
  private timer?: ReturnType<typeof setInterval>;
  private running?: Promise<BackupResult>;
  private failed = false;
  private stopped = false;
  private revision = 0;
  clearPreview() {
    this.revision++;
    clearTimeout(this.timeout);
    this.preview = undefined;
  }
  private view(state: BackupResult['state'], extra: Partial<BackupResult> = {}): BackupResult {
    let options;
    try {
      options = settings();
    } catch {
      state = 'failed';
    }
    return {
      state,
      every: options?.every ?? 0,
      keep: options?.keep ?? 7,
      last: options?.last || null,
      failed: this.failed,
      ...extra,
    };
  }
  start() {
    if (this.timer || this.stopped) return;
    const run = () => {
      void this.control({ type: 'due' });
    };
    run();
    this.timer = setInterval(run, 15 * 60_000);
    this.timer.unref();
  }
  busy() {
    return !!this.running;
  }
  async stop() {
    this.stopped = true;
    clearInterval(this.timer);
    this.clearPreview();
    await this.running;
    this.clearPreview();
  }
  control(action: BackupAction | { type: 'due' }): Promise<BackupResult> {
    if (action.type === 'read') return Promise.resolve(this.view('ok'));
    if (action.type === 'cancel') {
      this.clearPreview();
      return Promise.resolve(this.view('cancelled'));
    }
    if (this.running || this.stopped) return Promise.resolve(this.view('busy'));
    this.running = this.execute(action)
      .catch((e: unknown) => {
        if (action.type === 'due' || action.type === 'schedule') this.failed = true;
        return this.view((e as NodeJS.ErrnoException)?.code === 'EEXIST' ? 'exists' : 'failed');
      })
      .finally(() => {
        this.running = undefined;
      });
    return this.running;
  }
  private async execute(action: BackupAction | { type: 'due' }): Promise<BackupResult> {
    if (action.type === 'folder') {
      await openPathOrThrow(directory(), 'archives');
    } else if (action.type === 'disable') {
      fs.rmSync(scheduleFile(), { force: true });
      this.failed = false;
    } else if (action.type === 'schedule' || action.type === 'due') {
      const opts =
        action.type === 'schedule'
          ? {
              every: action.every,
              keep: action.keep,
              secret: await encrypt(action.password),
              last: 0,
            }
          : settings();
      if (!opts || Date.now() - opts.last < opts.every * 86400000) return this.view('ok');
      const password = await decrypt(opts.secret);
      if (action.type === 'schedule' && password !== action.password) throw Error('vault');
      const data = await locked(() => CodexAccountStore.archiveAccounts());
      if (!data.records.length) return this.view('empty');
      const root = directory();
      const file = path.join(root, 'auto-' + Date.now() + '-' + randomUUID() + '.cax');
      await writeArchive(file, data, password);
      writePrivateFileAtomically(scheduleFile(), JSON.stringify({ ...opts, last: Date.now() }));
      // Only verified, application-named archives in our own folder are eligible.
      const names = fs
        .readdirSync(root)
        .filter((n) => namePattern.test(n))
        .sort()
        .reverse();
      for (const name of names.filter((n) => path.join(root, n) !== file).slice(opts.keep - 1)) {
        const old = path.join(root, name);
        if (fs.lstatSync(old).isFile()) fs.unlinkSync(old);
      }
      this.failed = false;
      return this.view('ok', { count: data.records.length });
    } else if (action.type === 'export') {
      const selected = await dialog.showSaveDialog({
        defaultPath: 'QuotaWing ' + new Date().toISOString().slice(0, 10) + '.cax',
        filters,
      });
      if (selected.canceled || !selected.filePath) return this.view('cancelled');
      const data = await locked(() => CodexAccountStore.archiveAccounts());
      if (!data.records.length) return this.view('empty');
      const file = selected.filePath;
      await writeArchive(
        file.toLowerCase().endsWith('.cax') ? file : file + '.cax',
        data,
        action.password,
      );
      return this.view('ok', { count: data.records.length });
    } else if (action.type === 'preview') {
      this.clearPreview();
      const revision = this.revision;
      const selected = await dialog.showOpenDialog({ properties: ['openFile'], filters });
      if (selected.canceled || !selected.filePaths[0]) return this.view('cancelled');
      let archive;
      try {
        archive = await readArchive(selected.filePaths[0], action.password);
      } catch {
        return this.view('invalid');
      }
      const current = new Set((await CodexAccountStore.listAccounts()).map(getCodexIdentityKey));
      const records = archive.records.filter((row) => !current.has(getCodexIdentityKey(row)));
      if (this.revision !== revision || this.stopped) return this.view('cancelled');
      const ticket = randomUUID();
      this.preview = { ticket, records, expires: Date.now() + 120000 };
      this.timeout = setTimeout(() => this.clearPreview(), 120000);
      this.timeout.unref();
      return this.view('ok', {
        preview: {
          ticket,
          created: archive.created,
          total: archive.records.length,
          additions: records.length,
          names: records.map((row) =>
            (row.label || row.email || row.workspace?.title || '••••').slice(0, 160),
          ),
        },
      });
    } else if (action.type === 'restore') {
      const pending = this.preview;
      this.clearPreview();
      if (
        !pending ||
        pending.ticket !== action.ticket ||
        pending.expires <= Date.now() ||
        !pending.records.length
      )
        return this.view('expired');
      const count = await locked(() => CodexAccountStore.restoreMissing(pending.records));
      return this.view('ok', { count });
    }
    return this.view('ok');
  }
}
export const portableBackup = new PortableBackup();
