import type { AsyncEntry, Credential, EntryOptions } from '@napi-rs/keyring';

type CredentialEntry = Pick<AsyncEntry, 'getPassword' | 'setPassword' | 'deletePassword'>;
interface KeyringBinding {
  AsyncEntry: new (service: string, account: string, options?: EntryOptions) => CredentialEntry;
  findCredentialsAsync(service: string): Promise<Credential[]>;
}
export interface KeyringStore {
  getPassword(service: string, account: string): Promise<string | null>;
  setPassword(service: string, account: string, password: string): Promise<void>;
  deletePassword(service: string, account: string): Promise<boolean>;
  findCredentials(service: string): Promise<Credential[]>;
}

export function createKeyringStore(
  binding: KeyringBinding,
  platform: NodeJS.Platform = process.platform,
): KeyringStore {
  // Kernel keyutils does not survive reboot. The master key requires a persistent store.
  const options: EntryOptions | undefined =
    platform === 'linux' ? { linux: { store: 'secret-service' } } : undefined;
  const entry = (service: string, account: string) =>
    new binding.AsyncEntry(service, account, options);
  return {
    getPassword: async (service, account) => entry(service, account).getPassword(),
    setPassword: async (service, account, password) => {
      await entry(service, account).setPassword(password);
    },
    deletePassword: async (service, account) => await entry(service, account).deletePassword(),
    // Linux enumeration uses Secret Service directly; errors propagate without fallback.
    findCredentials: async (service) => await binding.findCredentialsAsync(service),
  };
}

export async function loadKeyringStore(): Promise<KeyringStore> {
  if (
    typeof __QUOTAWING_E2E_BUILD__ !== 'undefined' &&
    __QUOTAWING_E2E_BUILD__ &&
    process.env.QUOTAWING_E2E_RESILIENCE === '1'
  ) {
    return (await import('../tests/acceptance/packaged/keyring')).testKeyring;
  }
  return createKeyringStore(await import('@napi-rs/keyring'));
}
