import type { EntryOptions } from '@napi-rs/keyring';
import { describe, expect, it, vi } from 'vitest';
import { createKeyringStore } from '@/utils/keyringStore';

function bindingFixture() {
  const credentials = new Map<string, string>();
  const options: (EntryOptions | undefined)[] = [];
  const binding = {
    AsyncEntry: class {
      readonly key: string;
      constructor(service: string, account: string, option?: EntryOptions) {
        options.push(option);
        this.key = `${service}:${account}`;
      }
      async getPassword() {
        return credentials.get(this.key) ?? null;
      }
      async setPassword(password: string) {
        credentials.set(this.key, password);
      }
      async deletePassword() {
        return credentials.delete(this.key);
      }
    },
    findCredentialsAsync: vi.fn(async (service: string) =>
      [...credentials]
        .filter(([key]) => key.startsWith(`${service}:`))
        .map(([key, password]) => ({ account: key.slice(service.length + 1), password })),
    ),
  };
  return { binding, options, credentials };
}

describe('persistent credential store adapter', () => {
  it('pins every Linux read/write/delete to Secret Service and normalizes missing values', async () => {
    const { binding, options } = bindingFixture();
    const store = createKeyringStore(binding, 'linux');
    await expect(store.getPassword('fixture', 'master-key')).resolves.toBeNull();
    await store.setPassword('fixture', 'master-key', 'synthetic-key');
    await expect(store.getPassword('fixture', 'master-key')).resolves.toBe('synthetic-key');
    await expect(store.findCredentials('fixture')).resolves.toEqual([
      { account: 'master-key', password: 'synthetic-key' },
    ]);
    await expect(store.deletePassword('fixture', 'master-key')).resolves.toBe(true);
    await expect(store.getPassword('fixture', 'master-key')).resolves.toBeNull();
    await expect(store.deletePassword('fixture', 'master-key')).resolves.toBe(false);
    expect(options).toHaveLength(6);
    expect(options.every((value) => value?.linux?.store === 'secret-service')).toBe(true);
  });

  it('propagates unavailable persistent store and enumeration failures without creating another entry', async () => {
    const { binding, credentials } = bindingFixture();
    const unavailable = new Error('Secret Service unavailable');
    const attempts: (EntryOptions | undefined)[] = [];
    binding.AsyncEntry = class extends binding.AsyncEntry {
      constructor(service: string, account: string, options?: EntryOptions) {
        super(service, account, options);
        attempts.push(options);
        throw unavailable;
      }
    };
    binding.findCredentialsAsync.mockRejectedValue(unavailable);
    const store = createKeyringStore(binding, 'linux');
    await expect(store.setPassword('fixture', 'master-key', 'synthetic-key')).rejects.toBe(
      unavailable,
    );
    await expect(store.getPassword('fixture', 'master-key')).rejects.toBe(unavailable);
    await expect(store.deletePassword('fixture', 'master-key')).rejects.toBe(unavailable);
    await expect(store.findCredentials('fixture')).rejects.toBe(unavailable);
    expect(attempts).toEqual(
      Array.from({ length: 3 }, () => ({ linux: { store: 'secret-service' } })),
    );
    expect(credentials.size).toBe(0);
  });

  it.each(['win32'] as const)('preserves the OS provider selection on %s', async (platform) => {
    const { binding, options } = bindingFixture();
    const store = createKeyringStore(binding, platform);
    await store.setPassword('fixture', 'master-key', 'synthetic-key');
    await expect(store.getPassword('fixture', 'master-key')).resolves.toBe('synthetic-key');
    await expect(store.deletePassword('fixture', 'master-key')).resolves.toBe(true);
    expect(options).toEqual([undefined, undefined, undefined]);
  });
});
