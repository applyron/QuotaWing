import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  isAsyncEncryptionAvailable: vi.fn(),
  decryptStringAsync: vi.fn(),
  encryptStringAsync: vi.fn(),
  readFile: vi.fn(),
  writeFile: vi.fn(),
  rename: vi.fn(),
  unlink: vi.fn(),
  findCredentials: vi.fn(),
  getPassword: vi.fn(),
  setPassword: vi.fn(),
  deletePassword: vi.fn(),
  rm: vi.fn(),
}));

vi.mock('../../utils/logger', () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

vi.mock('electron', () => ({
  safeStorage: {
    isAsyncEncryptionAvailable: mocks.isAsyncEncryptionAvailable,
    decryptStringAsync: mocks.decryptStringAsync,
    encryptStringAsync: mocks.encryptStringAsync,
  },
  app: {
    getPath: vi.fn(() => '/test-user-data'),
    getAppPath: vi.fn(() => '/test-app'),
  },
}));

vi.mock('fs/promises', () => ({
  default: {
    readFile: mocks.readFile,
    writeFile: mocks.writeFile,
    rename: mocks.rename,
    unlink: mocks.unlink,
    rm: mocks.rm,
  },
}));

vi.mock('../../utils/keyringStore', () => ({
  loadKeyringStore: async () => ({
    findCredentials: mocks.findCredentials,
    getPassword: mocks.getPassword,
    setPassword: mocks.setPassword,
    deletePassword: mocks.deletePassword,
  }),
}));

function missingFileError(): NodeJS.ErrnoException {
  const error = new Error('not found') as NodeJS.ErrnoException;
  error.code = 'ENOENT';
  return error;
}

describe('security service health', () => {
  beforeEach(async () => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    vi.resetModules();
    vi.spyOn(process, 'platform', 'get').mockReturnValue('linux');

    mocks.isAsyncEncryptionAvailable.mockResolvedValue(false);
    mocks.decryptStringAsync.mockImplementation((data: Buffer) => {
      if (data.toString().startsWith('wrapped:'))
        return { result: data.toString().slice(8), shouldReEncrypt: false };
      throw new Error('not safeStorage data');
    });
    mocks.encryptStringAsync.mockImplementation((value: string) => Buffer.from(`wrapped:${value}`));
    mocks.readFile.mockRejectedValue(missingFileError());
    mocks.writeFile.mockResolvedValue(undefined);
    mocks.rename.mockResolvedValue(undefined);
    mocks.unlink.mockResolvedValue(undefined);
    mocks.findCredentials.mockRejectedValue(new Error('keyring unavailable'));
    mocks.getPassword.mockResolvedValue(null);
    mocks.setPassword.mockResolvedValue(undefined);
    mocks.deletePassword.mockResolvedValue(true);
    mocks.rm.mockResolvedValue(undefined);

    const { ServiceHealthRegistry } = await import('../../services/ServiceHealthRegistry');
    ServiceHealthRegistry.resetForTesting();
  });

  it('fails closed without creating a plaintext key when OS credential storage is unavailable', async () => {
    const { encrypt } = await import('../../utils/security');
    const { ServiceHealthRegistry } = await import('../../services/ServiceHealthRegistry');

    await expect(encrypt('secret')).rejects.toThrow('ERR_KEYCHAIN_UNAVAILABLE');

    expect(mocks.writeFile).not.toHaveBeenCalled();
    expect(mocks.rename).not.toHaveBeenCalled();
    const security = ServiceHealthRegistry.getSummary().services.find(
      (item) => item.id === 'security',
    );
    expect(security).toMatchObject({ state: 'error' });
  });

  it('blocks key creation and health checks when the listed credential cannot be read', async () => {
    mocks.findCredentials.mockResolvedValue([]);
    mocks.getPassword.mockRejectedValue(new Error('locked'));
    mocks.isAsyncEncryptionAvailable.mockResolvedValue(true);
    const { checkCredentialStorage, encrypt } = await import('../../utils/security');
    await expect(checkCredentialStorage()).rejects.toThrow('ERR_KEYCHAIN_UNAVAILABLE');
    await expect(encrypt('fixture')).rejects.toThrow('ERR_KEYCHAIN_UNAVAILABLE');
    expect(mocks.setPassword).not.toHaveBeenCalled();
    expect(mocks.writeFile).not.toHaveBeenCalled();
  });

  it('does not treat a listed key with a null lookup as a first install', async () => {
    mocks.findCredentials.mockResolvedValue([{ account: 'MasterKey' }]);
    mocks.getPassword.mockResolvedValue(null);
    const { encrypt } = await import('../../utils/security');
    await expect(encrypt('fixture')).rejects.toThrow('ERR_KEYCHAIN_UNAVAILABLE');
    expect(mocks.setPassword).not.toHaveBeenCalled();
    expect(mocks.writeFile).not.toHaveBeenCalled();
  });
  it('fails closed on Linux when Secret Service is unavailable', async () => {
    mocks.isAsyncEncryptionAvailable.mockResolvedValue(true);
    const { encrypt } = await import('../../utils/security');

    await expect(encrypt('secret')).rejects.toThrow('ERR_KEYCHAIN_UNAVAILABLE');

    expect(mocks.encryptStringAsync).not.toHaveBeenCalled();
    expect(mocks.writeFile).not.toHaveBeenCalled();
  });

  it('refuses to substitute a key when an unexpected envelope exists on Linux', async () => {
    mocks.isAsyncEncryptionAvailable.mockResolvedValue(true);
    mocks.readFile.mockResolvedValue(Buffer.from('protected'));
    mocks.findCredentials.mockResolvedValue([]);
    const { checkCredentialStorage } = await import('../../utils/security');
    await expect(checkCredentialStorage()).rejects.toThrow('ERR_KEYCHAIN_UNAVAILABLE');
    expect(mocks.decryptStringAsync).not.toHaveBeenCalled();
    expect(mocks.getPassword).not.toHaveBeenCalled();
    expect(mocks.writeFile).not.toHaveBeenCalled();
  });

  it('reads an existing envelope asynchronously without changing the key file', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32');
    mocks.isAsyncEncryptionAvailable.mockResolvedValue(true);
    mocks.readFile.mockResolvedValue(Buffer.from('wrapped:' + 'ab'.repeat(32)));
    const { checkCredentialStorage } = await import('../../utils/security');
    await checkCredentialStorage();
    expect(mocks.decryptStringAsync).toHaveBeenCalledOnce();
    expect(mocks.getPassword).not.toHaveBeenCalled();
    expect(mocks.writeFile).not.toHaveBeenCalled();
    mocks.isAsyncEncryptionAvailable.mockRejectedValue(new Error('locked'));
    await expect(checkCredentialStorage()).rejects.toThrow('ERR_KEYCHAIN_UNAVAILABLE');
    expect(mocks.setPassword).not.toHaveBeenCalled();
  });

  it('verifies the new Windows envelope before persisting it', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32');
    mocks.isAsyncEncryptionAvailable.mockResolvedValue(true);
    const { encrypt } = await import('../../utils/security');
    await expect(encrypt('fixture')).resolves.toMatch(/^[a-f0-9]+:/);
    expect(mocks.encryptStringAsync).toHaveBeenCalledOnce();
    expect(mocks.decryptStringAsync).toHaveBeenCalledOnce();
    expect(mocks.rename).toHaveBeenCalledOnce();
  });

  it('rejects an unprotected file without rewriting it or enrolling a new key', async () => {
    mocks.isAsyncEncryptionAvailable.mockResolvedValue(true);
    mocks.readFile.mockResolvedValue(Buffer.from('ab'.repeat(32)));
    const { checkCredentialStorage, encrypt } = await import('../../utils/security');
    await expect(checkCredentialStorage()).rejects.toThrow('ERR_KEYCHAIN_UNAVAILABLE');
    await expect(encrypt('fixture')).rejects.toThrow('ERR_KEYCHAIN_UNAVAILABLE');
    expect(mocks.setPassword).not.toHaveBeenCalled();
    expect(mocks.writeFile).not.toHaveBeenCalled();
    expect(mocks.unlink).not.toHaveBeenCalled();
  });

  it('does not switch to a different keyring key when a protected safeStorage envelope fails', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32');
    mocks.isAsyncEncryptionAvailable.mockResolvedValue(true);
    mocks.readFile.mockResolvedValue(Buffer.from('protected-envelope'));
    mocks.decryptStringAsync.mockImplementation(() => {
      throw new Error('safeStorage envelope unavailable');
    });
    mocks.findCredentials.mockResolvedValue([]);
    mocks.getPassword.mockResolvedValue('34'.repeat(32));
    const { encrypt } = await import('../../utils/security');

    await expect(encrypt('secret')).rejects.toThrow('ERR_KEYCHAIN_UNAVAILABLE');

    expect(mocks.getPassword).not.toHaveBeenCalled();
    expect(mocks.setPassword).not.toHaveBeenCalled();
    expect(mocks.writeFile).not.toHaveBeenCalled();
  });

  it('probes an available secure provider without creating persistent key material', async () => {
    mocks.isAsyncEncryptionAvailable.mockResolvedValue(true);
    mocks.findCredentials.mockResolvedValue([]);
    const { checkCredentialStorage } = await import('../../utils/security');

    await expect(checkCredentialStorage()).resolves.toBeUndefined();

    expect(mocks.encryptStringAsync).not.toHaveBeenCalled();
    expect(mocks.setPassword).not.toHaveBeenCalled();
    expect(mocks.writeFile).not.toHaveBeenCalled();
  });

  it('does not generate a replacement key while decrypting data whose key is missing', async () => {
    mocks.isAsyncEncryptionAvailable.mockResolvedValue(true);
    mocks.findCredentials.mockResolvedValue([]);
    const { decrypt } = await import('../../utils/security');

    await expect(decrypt(`${'00'.repeat(16)}:${'11'.repeat(16)}:22`)).rejects.toThrow(
      'ERR_CREDENTIAL_DECRYPT_FAILED',
    );

    expect(mocks.encryptStringAsync).not.toHaveBeenCalled();
    expect(mocks.setPassword).not.toHaveBeenCalled();
  });

  it('drains an admitted key write before deletion and rejects new crypto and health work', async () => {
    const started = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    let stored: string | null = null;
    mocks.findCredentials.mockImplementation(async () =>
      stored ? [{ account: 'MasterKey', password: stored }] : [],
    );
    mocks.getPassword.mockImplementation(async () => stored);
    mocks.setPassword.mockImplementation(async (_service, _account, value: string) => {
      started.resolve();
      await resume.promise;
      stored = value;
    });
    mocks.deletePassword.mockImplementation(async () => {
      stored = null;
      return true;
    });
    const { encrypt, decrypt, checkCredentialStorage, removeManagerKeyMaterial } =
      await import('../../utils/security');
    const writing = encrypt('ephemeral fixture');
    await started.promise;
    const removal = removeManagerKeyMaterial();
    const joined = removeManagerKeyMaterial();

    await expect(encrypt('new work')).rejects.toThrow('ERR_CREDENTIAL_OPERATIONS_CLOSED');
    await expect(decrypt('invalid')).rejects.toThrow('ERR_CREDENTIAL_OPERATIONS_CLOSED');
    await expect(checkCredentialStorage()).rejects.toThrow('ERR_CREDENTIAL_OPERATIONS_CLOSED');
    expect(mocks.deletePassword).not.toHaveBeenCalled();
    expect(mocks.rm).not.toHaveBeenCalled();

    resume.resolve();
    await expect(writing).resolves.toMatch(/^[a-f0-9]+:/);
    await Promise.all([removal, joined]);
    expect(stored).toBeNull();
    expect(mocks.setPassword).toHaveBeenCalledOnce();
    expect(mocks.deletePassword).toHaveBeenCalledOnce();
    expect(mocks.rm).toHaveBeenCalledOnce();
    await expect(encrypt('after deletion')).rejects.toThrow('ERR_CREDENTIAL_OPERATIONS_CLOSED');
    expect(mocks.setPassword).toHaveBeenCalledOnce();
  });

  it('remains closed after failed deletion and preserves the protected envelope', async () => {
    mocks.findCredentials.mockResolvedValue([{ account: 'MasterKey', password: 'fixture' }]);
    const { removeManagerKeyMaterial, encrypt, checkCredentialStorage } =
      await import('../../utils/security');
    await expect(removeManagerKeyMaterial()).rejects.toThrow('ERR_KEYCHAIN_UNAVAILABLE');
    expect(mocks.rm).not.toHaveBeenCalled();
    await expect(encrypt('after failure')).rejects.toThrow('ERR_CREDENTIAL_OPERATIONS_CLOSED');
    await expect(checkCredentialStorage()).rejects.toThrow('ERR_CREDENTIAL_OPERATIONS_CLOSED');
    expect(mocks.setPassword).not.toHaveBeenCalled();
    mocks.findCredentials.mockResolvedValue([]);
    await expect(removeManagerKeyMaterial()).resolves.toBeUndefined();
    expect(mocks.rm).toHaveBeenCalledOnce();
  });

  it('does not hang the drain when admitted work fails', async () => {
    const started = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    mocks.readFile.mockImplementation(async () => {
      started.resolve();
      await resume.promise;
      throw new Error('storage read failed');
    });
    mocks.findCredentials.mockResolvedValue([]);
    const { encrypt, removeManagerKeyMaterial } = await import('../../utils/security');
    const writing = encrypt('ephemeral fixture');
    const rejected = expect(writing).rejects.toThrow('ERR_KEYCHAIN_UNAVAILABLE');
    await started.promise;
    const removal = removeManagerKeyMaterial();
    resume.resolve();
    await rejected;
    await removal;
    expect(mocks.rm).toHaveBeenCalledOnce();
    expect(mocks.setPassword).not.toHaveBeenCalled();
  });
});
