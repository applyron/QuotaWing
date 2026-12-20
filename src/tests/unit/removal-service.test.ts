import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RemovalPreparationService, type RemovalMode } from '@/removal/service';

const temporaryRoots: string[] = [];

async function temporaryDirectory(): Promise<string> {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'quotawing-removal-test-'));
  temporaryRoots.push(directory);
  return directory;
}

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(
    temporaryRoots.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true })),
  );
});

function dependencies(dataPaths: string[]) {
  return {
    quiesceWork: vi.fn(async () => undefined),
    disableAutoStart: vi.fn(async () => undefined),
    removeManagerCredentials: vi.fn(async () => undefined),
    closeDatabase: vi.fn(),
    closeLogs: vi.fn(async () => undefined),
    dataPaths,
    scheduleQuit: vi.fn<(mode: RemovalMode) => void>(),
  };
}

describe('kaldırmaya hazırlama servisi', () => {
  it('varsayılan olarak verileri korur ve autostartı kapatır', async () => {
    const directory = await temporaryDirectory();
    const marker = path.join(directory, 'preserved.txt');
    await fs.writeFile(marker, 'koru');
    const deps = dependencies([directory]);
    const service = new RemovalPreparationService(deps);

    const status = await service.prepare({});

    expect(status).toEqual({
      schemaVersion: 2,
      state: 'prepared',
      mode: 'preserve',
      dataDeleted: false,
      credentialsDeleted: false,
      dataCleanup: 'not_started',
      restartRequired: true,
      errorCode: null,
    });
    expect(deps.disableAutoStart).toHaveBeenCalledOnce();
    expect(deps.removeManagerCredentials).not.toHaveBeenCalled();
    expect(await fs.readFile(marker, 'utf8')).toBe('koru');
    expect(deps.scheduleQuit).toHaveBeenCalledWith('preserve');
  });

  it('yazılı onay eşleşmezse hiçbir yaşam döngüsü veya veri işlemi başlatmaz', async () => {
    const deps = dependencies([await temporaryDirectory()]);
    const service = new RemovalPreparationService(deps);

    const status = await service.prepare({
      mode: 'delete_all',
      confirmation: 'sil',
    });

    expect(status.errorCode).toBe('confirmation_required');
    expect(deps.disableAutoStart).not.toHaveBeenCalled();
    expect(deps.scheduleQuit).not.toHaveBeenCalled();
  });

  it('yazılı onayla keychain ve yerel veriyi silip secretsız durum döndürür', async () => {
    const directory = await temporaryDirectory();
    await fs.writeFile(path.join(directory, 'session.log'), 'secret=should-not-leak');
    const deps = dependencies([directory]);
    const service = new RemovalPreparationService(deps);

    const status = await service.prepare({
      mode: 'delete_all',
      confirmation: 'TÜM VERİLERİ SİL',
    });

    await expect(fs.stat(directory)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(deps.removeManagerCredentials).toHaveBeenCalledOnce();
    expect(deps.closeDatabase).toHaveBeenCalledOnce();
    expect(deps.closeLogs).toHaveBeenCalledOnce();
    expect(deps.scheduleQuit).toHaveBeenCalledWith('delete_all');
    expect(status).toEqual({
      schemaVersion: 2,
      state: 'prepared',
      mode: 'delete_all',
      dataDeleted: true,
      credentialsDeleted: true,
      dataCleanup: 'complete',
      restartRequired: true,
      errorCode: null,
    });
    expect(JSON.stringify(status)).not.toContain('secret');
    expect(JSON.stringify(status)).not.toContain(directory);
  });

  it('keychain silme arızasında veri dosyalarını koruyup kapalı hata verir', async () => {
    const directory = await temporaryDirectory();
    const marker = path.join(directory, 'preserved.db');
    await fs.writeFile(marker, 'veri');
    const deps = dependencies([directory]);
    deps.removeManagerCredentials.mockRejectedValueOnce(new Error('KEYCHAIN_UNAVAILABLE'));
    const service = new RemovalPreparationService(deps);

    const status = await service.prepare({
      mode: 'delete_all',
      confirmation: 'DELETE ALL DATA',
    });

    expect(status.errorCode).toBe('credential_delete_failed');
    expect(await fs.readFile(marker, 'utf8')).toBe('veri');
    expect(deps.closeDatabase).not.toHaveBeenCalled();
    expect(deps.closeLogs).not.toHaveBeenCalled();
    expect(deps.scheduleQuit).not.toHaveBeenCalled();
  });

  it('rejects a target symlink before stopping work or deleting credentials', async () => {
    const root = await temporaryDirectory();
    const external = await temporaryDirectory();
    const marker = path.join(external, 'preserved.db');
    await fs.writeFile(marker, 'preserve');
    const link = path.join(root, 'linked-data');
    await fs.symlink(external, link);
    const deps = dependencies([link]);
    const service = new RemovalPreparationService(deps);

    const result = await service.prepare({ mode: 'delete_all', confirmation: 'DELETE ALL DATA' });

    expect(result).toMatchObject({ errorCode: 'preflight_failed', restartRequired: false });
    expect(deps.quiesceWork).not.toHaveBeenCalled();
    expect(deps.removeManagerCredentials).not.toHaveBeenCalled();
    expect(await fs.readFile(marker, 'utf8')).toBe('preserve');
  });

  it('rejects symlink ancestors and broad roots without mutating anything', async () => {
    const root = await temporaryDirectory();
    const external = await temporaryDirectory();
    await fs.mkdir(path.join(external, 'data'));
    await fs.symlink(external, path.join(root, 'link'));
    for (const target of [
      '/',
      os.homedir(),
      path.dirname(process.cwd()),
      path.join(root, 'link', 'data'),
    ]) {
      const deps = dependencies([target]);
      const result = await new RemovalPreparationService(deps).prepare({
        mode: 'delete_all',
        confirmation: 'DELETE ALL DATA',
      });
      expect(result.errorCode).toBe('preflight_failed');
      expect(deps.disableAutoStart).not.toHaveBeenCalled();
      expect(deps.removeManagerCredentials).not.toHaveBeenCalled();
    }
  });

  it('waits for admitted work before credential deletion and joins duplicate requests', async () => {
    const root = await temporaryDirectory();
    const started = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const order: string[] = [];
    const deps = dependencies([root]);
    deps.quiesceWork.mockImplementation(async () => {
      started.resolve();
      await resume.promise;
      await fs.writeFile(path.join(root, 'last-write.db'), 'admitted write');
      order.push('drained');
    });
    deps.removeManagerCredentials.mockImplementation(async () => {
      order.push('credentials');
    });
    const service = new RemovalPreparationService(deps);
    const operation = service.prepare({ mode: 'delete_all', confirmation: 'DELETE ALL DATA' });
    await started.promise;
    expect(service.getStatus()).toMatchObject({
      state: 'preparing',
      errorCode: null,
      credentialsDeleted: false,
    });
    expect(deps.removeManagerCredentials).not.toHaveBeenCalled();
    const duplicate = service.prepare({ mode: 'delete_all', confirmation: 'DELETE ALL DATA' });
    resume.resolve();
    const [first, second] = await Promise.all([operation, duplicate]);
    expect(first).toEqual(second);
    expect(order).toEqual(['drained', 'credentials']);
    expect(deps.quiesceWork).toHaveBeenCalledOnce();
    await expect(fs.stat(root)).rejects.toMatchObject({ code: 'ENOENT' });
    await service.prepare({ mode: 'preserve' });
    expect(deps.scheduleQuit).toHaveBeenCalledOnce();
  });

  it('preserves data when work shutdown fails and prevents a different mode in that process', async () => {
    const root = await temporaryDirectory();
    await fs.writeFile(path.join(root, 'preserved.db'), 'preserve');
    const deps = dependencies([root]);
    deps.quiesceWork.mockRejectedValueOnce(new Error('worker still running'));
    const service = new RemovalPreparationService(deps);
    const failed = await service.prepare({ mode: 'delete_all', confirmation: 'DELETE ALL DATA' });
    expect(failed).toMatchObject({
      errorCode: 'work_shutdown_failed',
      restartRequired: true,
      dataCleanup: 'not_started',
    });
    expect(deps.removeManagerCredentials).not.toHaveBeenCalled();
    expect(await fs.readFile(path.join(root, 'preserved.db'), 'utf8')).toBe('preserve');
    expect((await service.prepare({ mode: 'preserve' })).errorCode).toBe('restart_required');
    expect(deps.quiesceWork).toHaveBeenCalledOnce();
    expect(
      (await service.prepare({ mode: 'delete_all', confirmation: 'DELETE ALL DATA' })).state,
    ).toBe('prepared');
  });

  it('rechecks target identity after draining before deleting any credentials', async () => {
    const root = await temporaryDirectory();
    const target = path.join(root, 'data');
    await fs.mkdir(target);
    const deps = dependencies([target]);
    deps.quiesceWork.mockImplementation(async () => {
      await fs.rename(target, path.join(root, 'original'));
      await fs.mkdir(target);
      await fs.writeFile(path.join(target, 'replacement.db'), 'preserve');
    });
    const result = await new RemovalPreparationService(deps).prepare({
      mode: 'delete_all',
      confirmation: 'DELETE ALL DATA',
    });
    expect(result.errorCode).toBe('preflight_failed');
    expect(deps.removeManagerCredentials).not.toHaveBeenCalled();
    expect(await fs.readFile(path.join(target, 'replacement.db'), 'utf8')).toBe('preserve');
  });

  it('reports partial deletion truthfully and can clean remaining data on a confirmed retry', async () => {
    const first = await temporaryDirectory();
    const second = await temporaryDirectory();
    await fs.writeFile(path.join(second, 'remaining.db'), 'remain');
    const remove = fs.rm.bind(fs);
    let failed = false;
    vi.spyOn(fs, 'rm').mockImplementation(async (target, options) => {
      if (target === second && !failed) {
        failed = true;
        throw new Error('synthetic cleanup failure');
      }
      return remove(target, options);
    });
    const deps = dependencies([first, second]);
    const service = new RemovalPreparationService(deps);
    const result = await service.prepare({ mode: 'delete_all', confirmation: 'DELETE ALL DATA' });
    expect(result).toMatchObject({
      state: 'failed',
      errorCode: 'cleanup_failed',
      credentialsDeleted: true,
      dataDeleted: false,
      dataCleanup: 'partial',
    });
    await expect(fs.stat(first)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await fs.readFile(path.join(second, 'remaining.db'), 'utf8')).toBe('remain');
    expect(deps.scheduleQuit).not.toHaveBeenCalled();
    const retried = await service.prepare({ mode: 'delete_all', confirmation: 'DELETE ALL DATA' });
    expect(retried).toMatchObject({
      state: 'prepared',
      dataDeleted: true,
      dataCleanup: 'complete',
    });
    await expect(fs.stat(second)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(deps.disableAutoStart).toHaveBeenCalledOnce();
  });

  it('collapses overlapping targets and does not follow symlinks inside data', async () => {
    const root = await temporaryDirectory();
    const external = await temporaryDirectory();
    const child = path.join(root, 'nested');
    await fs.mkdir(child);
    await fs.writeFile(path.join(external, 'preserved.db'), 'preserve');
    await fs.symlink(external, path.join(child, 'external-link'));
    const deps = dependencies([root, child, root]);
    const result = await new RemovalPreparationService(deps).prepare({
      mode: 'delete_all',
      confirmation: 'DELETE ALL DATA',
    });
    expect(result.dataDeleted).toBe(true);
    expect(await fs.readFile(path.join(external, 'preserved.db'), 'utf8')).toBe('preserve');
  });

  it('rejects an encoded nested mount point before changing credentials', async () => {
    const root = await temporaryDirectory();
    const mount = path.join(root, 'mounted data');
    await fs.mkdir(mount);
    const originalRead = fs.readFile.bind(fs);
    vi.spyOn(fs, 'readFile').mockImplementation((...args) => {
      if (args[0] === '/proc/self/mountinfo') {
        return Promise.resolve(`1 0 0:1 / ${mount.replaceAll(' ', '\\040')} rw - tmpfs tmpfs rw\n`);
      }
      return originalRead(...args);
    });
    const deps = dependencies([root]);
    const result = await new RemovalPreparationService(deps).prepare({
      mode: 'delete_all',
      confirmation: 'DELETE ALL DATA',
    });
    expect(result.errorCode).toBe('preflight_failed');
    expect(deps.removeManagerCredentials).not.toHaveBeenCalled();
    expect(deps.quiesceWork).not.toHaveBeenCalled();
  });

  it('does not report preparation success when autostart removal fails', async () => {
    const root = await temporaryDirectory();
    const deps = dependencies([root]);
    deps.disableAutoStart.mockRejectedValueOnce(new Error('autostart file cannot be removed'));
    const result = await new RemovalPreparationService(deps).prepare({
      mode: 'delete_all',
      confirmation: 'DELETE ALL DATA',
    });
    expect(result).toMatchObject({
      state: 'failed',
      errorCode: 'work_shutdown_failed',
      credentialsDeleted: false,
    });
    expect(deps.removeManagerCredentials).not.toHaveBeenCalled();
    expect(deps.scheduleQuit).not.toHaveBeenCalled();
    expect((await fs.stat(root)).isDirectory()).toBe(true);
  });
});
