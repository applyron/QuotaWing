import { canUnlockAccountStore, hasProtectedAccountData } from '../codex/codexStore/storage';
import { loadKeyringStore, type KeyringStore } from './keyringStore';
import crypto from 'crypto';
import { logger } from './logger';
import { safeStorage, app } from 'electron';
import path from 'path';
import fs from 'fs/promises';
import { MANAGER_KEYCHAIN_SERVICE_NAME } from '../config/managerBrand';
import { ServiceHealthRegistry } from '../services/ServiceHealthRegistry';

const SERVICE_NAME = MANAGER_KEYCHAIN_SERVICE_NAME;
const ACCOUNT_NAME = 'MasterKey';
const KEYCHAIN_ERROR_CODE = 'ERR_KEYCHAIN_UNAVAILABLE';
const KEYCHAIN_KEY_CONFLICT_CODE = 'ERR_CREDENTIAL_KEY_CONFLICT';
const CREDENTIAL_DECRYPT_ERROR_CODE = 'ERR_CREDENTIAL_DECRYPT_FAILED';
const CREDENTIAL_DECRYPT_HINT_RELOGIN = 'HINT_RELOGIN';
const HEALTHY_SECURITY_MESSAGE = 'Credential storage is backed by OS-protected storage.';

type KeySource = 'safeStorage' | 'keyring';

interface DecryptOptions {
  suppressAuthTagMismatchLog?: boolean;
}

interface MasterKeyState {
  key: Buffer;
  source: KeySource;
}

// Cache the key in memory to avoid frequent system calls
let cachedMasterKey: Buffer | null = null;
let cachedMasterKeySource: KeySource | null = null;

function assertMatchingMasterKey(key: Buffer): void {
  const matches = cachedMasterKey
    ? crypto.timingSafeEqual(cachedMasterKey, key)
    : canUnlockAccountStore((record) => {
        if (!/^[a-f0-9]{32}:[a-f0-9]{32}:(?:[a-f0-9]{2})+$/i.test(record)) return false;
        const [iv, tag, data] = record.split(':');
        try {
          decryptWithKey(key, iv, tag, data);
          return true;
        } catch {
          return false;
        }
      });
  if (!matches) throw new Error(KEYCHAIN_KEY_CONFLICT_CODE);
}

function cacheMasterKey(key: Buffer, source: KeySource) {
  assertMatchingMasterKey(key);
  cachedMasterKey = key;
  cachedMasterKeySource = source;
}

function getCachedMasterKey() {
  if (!cachedMasterKey || !cachedMasterKeySource) {
    return null;
  }

  return { key: cachedMasterKey, source: cachedMasterKeySource };
}

// Lock to prevent concurrent key generation
let keyGenerationInProgress: Promise<MasterKeyState> | null = null;
let acceptingCredentialOperations = true;
const credentialOperations = new Set<Promise<unknown>>();
let keyRemovalInProgress: Promise<void> | null = null;

async function runCredentialOperation<T>(action: () => Promise<T>): Promise<T> {
  if (!acceptingCredentialOperations) {
    throw new Error('ERR_CREDENTIAL_OPERATIONS_CLOSED');
  }
  const operation = Promise.resolve().then(action);
  credentialOperations.add(operation);
  try {
    return await operation;
  } finally {
    credentialOperations.delete(operation);
  }
}

/** Close admission synchronously, then wait without cancelling a key write halfway. */
async function quiesceCredentialOperations(): Promise<void> {
  acceptingCredentialOperations = false;
  await Promise.allSettled([...credentialOperations]);
}

function getFallbackKeyPath(): string {
  const userDataPath = app.getPath('userData');
  return path.join(userDataPath, '.mk');
}

async function tryKeyring(): Promise<{ store: KeyringStore; listed: boolean } | null> {
  try {
    // Native modules may fail to load in production builds
    const keyring = await loadKeyringStore();
    const entries = await keyring.findCredentials(SERVICE_NAME);
    return { store: keyring, listed: entries.some((entry) => entry.account === ACCOUNT_NAME) };
  } catch (error) {
    logger.warn('Security: keyring is unavailable', error);
    return null;
  }
}

type MasterKeyFileState = { kind: 'missing' } | { kind: 'protected'; encrypted: Buffer };

async function readMasterKeyFile(keyPath: string): Promise<MasterKeyFileState> {
  try {
    const contents = await fs.readFile(keyPath);
    if (isValidMasterKeyHex(contents.toString('utf8')))
      throw new Error('ERR_UNPROTECTED_MASTER_KEY');
    return { kind: 'protected', encrypted: contents };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { kind: 'missing' };
    }
    throw error;
  }
}

function isValidMasterKeyHex(value: string): boolean {
  return /^[a-f0-9]{64}$/i.test(value);
}

async function readProtectedSafeStorageKey(state: MasterKeyFileState): Promise<Buffer> {
  if (state.kind !== 'protected') {
    throw new Error('ERR_SAFE_STORAGE_KEY_NOT_PROTECTED');
  }

  const { result: hexKey } = await safeStorage.decryptStringAsync(state.encrypted);
  if (!isValidMasterKeyHex(hexKey)) {
    throw new Error('ERR_SAFE_STORAGE_KEY_INVALID');
  }
  return Buffer.from(hexKey, 'hex');
}

async function persistSafeStorageKey(keyPath: string, key: Buffer): Promise<void> {
  const encrypted = await safeStorage.encryptStringAsync(key.toString('hex'));
  if ((await safeStorage.decryptStringAsync(encrypted)).result !== key.toString('hex')) {
    throw new Error('ERR_CREDENTIAL_KEY_WRITE_VERIFY_FAILED');
  }
  await atomicWriteFile(keyPath, encrypted, { mode: 0o600 });
}

async function readKeyringKey(keyring: KeyringStore): Promise<Buffer | null> {
  const existingKey = await keyring.getPassword(SERVICE_NAME, ACCOUNT_NAME);
  if (existingKey === null) {
    return null;
  }
  if (!isValidMasterKeyHex(existingKey)) {
    throw new Error(KEYCHAIN_KEY_CONFLICT_CODE);
  }
  return Buffer.from(existingKey, 'hex');
}

async function persistKeyringKey(keyring: KeyringStore, key: Buffer): Promise<void> {
  const hexKey = key.toString('hex');
  await keyring.setPassword(SERVICE_NAME, ACCOUNT_NAME, hexKey);
  const verified = await keyring.getPassword(SERVICE_NAME, ACCOUNT_NAME);
  if (verified !== hexKey) {
    throw new Error('ERR_CREDENTIAL_KEY_WRITE_VERIFY_FAILED');
  }
}

/**
 * Atomic file write to prevent data races
 * Writes to a temp file first, then renames atomically
 */
async function atomicWriteFile(
  filePath: string,
  data: Buffer | string,
  options?: { mode?: number },
): Promise<void> {
  const tempPath = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  try {
    await fs.writeFile(tempPath, data, { mode: options?.mode ?? 0o600 });
    await fs.rename(tempPath, filePath);
  } catch (error) {
    // Clean up temp file if rename failed
    try {
      await fs.unlink(tempPath);
    } catch {
      // Ignore cleanup errors
    }
    throw error;
  }
}

async function getPrimaryMasterKey(createIfMissing = true): Promise<MasterKeyState> {
  const cached = getCachedMasterKey();
  if (cached && !createIfMissing) {
    return cached;
  }

  if (keyGenerationInProgress) {
    return keyGenerationInProgress;
  }

  keyGenerationInProgress = resolvePrimaryMasterKey(createIfMissing).then((state) => {
    if (!state) {
      throw new Error(
        createIfMissing
          ? KEYCHAIN_ERROR_CODE
          : `${CREDENTIAL_DECRYPT_ERROR_CODE}|${CREDENTIAL_DECRYPT_HINT_RELOGIN}`,
      );
    }
    return state;
  });
  try {
    return await keyGenerationInProgress;
  } finally {
    keyGenerationInProgress = null;
  }
}

async function resolvePrimaryMasterKey(createIfMissing: boolean): Promise<MasterKeyState | null> {
  const keyPath = getFallbackKeyPath();
  let keyFile: MasterKeyFileState;
  try {
    keyFile = await readMasterKeyFile(keyPath);
  } catch (error) {
    logger.error('Security: Failed to inspect master key file', error);
    return failCredentialStorage(error);
  }
  let safeStorageError: unknown = null;
  // Linux may report async encryption available even without a vault.
  // Require Secret Service there. On Windows Electron uses DPAPI.
  const secureSafeStorage =
    process.platform === 'win32' &&
    (await safeStorage.isAsyncEncryptionAvailable().catch((error: unknown) => {
      safeStorageError = error;
      return false;
    }));

  if (secureSafeStorage && keyFile.kind === 'protected') {
    try {
      const key = await readProtectedSafeStorageKey(keyFile);
      cacheMasterKey(key, 'safeStorage');
      logger.info('Security: Loaded master key via safeStorage');
      ServiceHealthRegistry.markReady('security', HEALTHY_SECURITY_MESSAGE);
      return { key, source: 'safeStorage' };
    } catch (error) {
      safeStorageError = error;
      logger.warn('Security: Failed to decrypt the authoritative safeStorage master key', error);
    }
  }

  if (keyFile.kind === 'protected') {
    return failCredentialStorage(safeStorageError);
  }

  let keyring: KeyringStore | null;
  let keyringError: unknown = null;
  try {
    const provider = await tryKeyring();
    keyring = provider?.store ?? null;
    if (keyring) {
      const existingKey = await readKeyringKey(keyring);
      if (provider?.listed && !existingKey) throw new Error(KEYCHAIN_ERROR_CODE);
      if (existingKey) {
        cacheMasterKey(existingKey, 'keyring');
        logger.info('Security: Loaded master key via keyring');
        ServiceHealthRegistry.markReady('security', HEALTHY_SECURITY_MESSAGE);
        return { key: existingKey, source: 'keyring' };
      }
    }
  } catch (error) {
    return failCredentialStorage(error);
  }

  if (cachedMasterKey) {
    return failCredentialStorage(keyringError ?? safeStorageError);
  }

  try {
    if (hasProtectedAccountData()) throw new Error('ERR_EXISTING_ACCOUNT_KEY_MISSING');
  } catch (error) {
    return failCredentialStorage(error);
  }

  if (!createIfMissing) {
    if (secureSafeStorage || keyring) {
      ServiceHealthRegistry.markReady('security', HEALTHY_SECURITY_MESSAGE);
      return null;
    }
    return failCredentialStorage(keyringError ?? safeStorageError);
  }

  const generatedKey = crypto.randomBytes(32);
  if (secureSafeStorage) {
    try {
      await persistSafeStorageKey(keyPath, generatedKey);
      cacheMasterKey(generatedKey, 'safeStorage');
      logger.info('Security: Generated new master key via safeStorage');
      ServiceHealthRegistry.markReady('security', HEALTHY_SECURITY_MESSAGE);
      return { key: generatedKey, source: 'safeStorage' };
    } catch (error) {
      safeStorageError = error;
      logger.warn('Security: Failed to create safeStorage master key; trying keyring', error);
    }
  }

  if (keyring) {
    try {
      await persistKeyringKey(keyring, generatedKey);
      cacheMasterKey(generatedKey, 'keyring');
      logger.info('Security: Generated new master key via keyring');
      ServiceHealthRegistry.markReady('security', HEALTHY_SECURITY_MESSAGE);
      return { key: generatedKey, source: 'keyring' };
    } catch (error) {
      keyringError = error;
    }
  }

  return failCredentialStorage(keyringError ?? safeStorageError);
}

function failCredentialStorage(error: unknown): never {
  const directCode = error instanceof Error ? error.message : '';
  if (directCode === KEYCHAIN_KEY_CONFLICT_CODE) {
    ServiceHealthRegistry.markError('security', 'Credential storage contains conflicting keys.');
    throw error;
  }

  logger.error('Security: Failed to access keychain/credential manager', error);
  ServiceHealthRegistry.markError('security', 'Credential storage is unavailable.');
  throw new Error(KEYCHAIN_ERROR_CODE);
}

export async function checkCredentialStorage(): Promise<void> {
  return runCredentialOperation(checkCredentialStorageInternal);
}

async function checkCredentialStorageInternal(): Promise<void> {
  try {
    const resolved = await resolvePrimaryMasterKey(false);
    if (!resolved) {
      cachedMasterKey?.fill(0);
      cachedMasterKey = null;
      cachedMasterKeySource = null;
    }
  } catch (error) {
    cachedMasterKey?.fill(0);
    cachedMasterKey = null;
    cachedMasterKeySource = null;
    throw error;
  }
}

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 16;

export async function removeManagerKeyMaterial(): Promise<void> {
  if (keyRemovalInProgress) return keyRemovalInProgress;
  keyRemovalInProgress = removeManagerKeyMaterialInternal();
  try {
    await keyRemovalInProgress;
  } finally {
    keyRemovalInProgress = null;
  }
}

async function removeManagerKeyMaterialInternal(): Promise<void> {
  await quiesceCredentialOperations();
  let keyring: KeyringStore;
  try {
    keyring = await loadKeyringStore();
    const credentials = await keyring.findCredentials(SERVICE_NAME);
    await Promise.all(
      credentials.map(({ account }) => keyring.deletePassword(SERVICE_NAME, account)),
    );
    if ((await keyring.findCredentials(SERVICE_NAME)).length > 0) {
      throw new Error('MANAGER_KEYCHAIN_DELETE_FAILED');
    }
  } catch {
    throw new Error(KEYCHAIN_ERROR_CODE);
  }
  await fs.rm(getFallbackKeyPath(), { force: true });
  cachedMasterKey?.fill(0);
  cachedMasterKey = null;
  cachedMasterKeySource = null;
}

/**
 * Encrypts a string using AES-256-GCM.
 * Output format: "iv_hex:auth_tag_hex:ciphertext_hex"
 */
export async function encrypt(text: string): Promise<string> {
  return runCredentialOperation(() => encryptInternal(text));
}

async function encryptInternal(text: string): Promise<string> {
  try {
    const { key } = await getPrimaryMasterKey();
    return encryptWithKey(key, text);
  } catch (error) {
    logger.error('Security: Encryption failed', error);
    if (error instanceof Error && error.message.startsWith('ERR_')) {
      throw error;
    }
    throw new Error('Encryption failed', { cause: error });
  }
}

function encryptWithKey(key: Buffer, text: string): string {
  const iv = crypto.randomBytes(IV_LENGTH);

  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);

  let encrypted = cipher.update(text, 'utf8', 'hex');
  encrypted += cipher.final('hex');

  const authTag = cipher.getAuthTag();

  return `${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted}`;
}

function decryptWithKey(
  key: Buffer,
  ivHex: string,
  authTagHex: string,
  encryptedHex: string,
): string {
  const iv = Buffer.from(ivHex, 'hex');
  const authTag = Buffer.from(authTagHex, 'hex');

  const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
  decipher.setAuthTag(authTag);

  let decrypted = decipher.update(encryptedHex, 'hex', 'utf8');
  decrypted += decipher.final('utf8');

  return decrypted;
}

function isAuthTagMismatchError(errorMessage: string): boolean {
  const normalized = errorMessage.toLowerCase();
  return (
    normalized.includes('unable to authenticate data') ||
    normalized.includes('auth tag') ||
    normalized.includes('bad decrypt')
  );
}

async function decryptWithPrimaryKey(text: string, options?: DecryptOptions): Promise<string> {
  const parts = text.split(':');
  if (parts.length !== 3) {
    throw new Error('Invalid encrypted data format');
  }

  const [ivHex, authTagHex, encryptedHex] = parts;

  if (
    !/^[a-f0-9]{32}$/i.test(ivHex) ||
    !/^[a-f0-9]{32}$/i.test(authTagHex) ||
    !/^(?:[a-f0-9]{2})+$/i.test(encryptedHex)
  ) {
    logger.warn('Security: Invalid encrypted format - not valid hex');
    throw new Error('Invalid encrypted data format');
  }

  const primary = await getPrimaryMasterKey(false);
  try {
    return decryptWithKey(primary.key, ivHex, authTagHex, encryptedHex);
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);

    if (errorMessage.includes('Invalid key length') || errorMessage.includes('Invalid IV length')) {
      logger.error('Security: Decryption failed - corrupted encrypted data');
      throw new Error('Decryption failed: Corrupted encrypted data', { cause: error });
    }

    if (!isAuthTagMismatchError(errorMessage)) {
      logger.error('Security: Decryption failed', error);
      throw new Error('Decryption failed', { cause: error });
    }

    if (!options?.suppressAuthTagMismatchLog) {
      logger.error(
        'Security: Decryption failed - authentication tag mismatch (wrong key or corrupted data)',
      );
    }
    throw new Error(`${CREDENTIAL_DECRYPT_ERROR_CODE}|${CREDENTIAL_DECRYPT_HINT_RELOGIN}`, {
      cause: error,
    });
  }
}

/**
 * Decrypts a string using AES-256-GCM.
 * Input format: "iv_hex:auth_tag_hex:ciphertext_hex"
 */
export async function decrypt(text: string, options?: DecryptOptions): Promise<string> {
  return runCredentialOperation(() => decryptWithPrimaryKey(text, options));
}
