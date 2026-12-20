import { randomUUID } from 'node:crypto';
import { loadKeyringStore } from '@/utils/keyringStore';
import { describe, expect, it } from 'vitest';
import { getPlatformAdapter } from '@/platform';

describe('platform credential store acceptance', () => {
  it('gerçek OS credential store üzerinde yazma, okuma ve doğrulanmış silme yapar', async () => {
    const adapter = getPlatformAdapter();
    const service = `QuotaWing.CredentialAcceptance.${randomUUID()}`;
    const account = 'credential-store-acceptance';
    const secret = 'codex-account-ephemeral-probe';
    const keyring = await loadKeyringStore();
    try {
      await adapter.smokeCredentialStore(async () => {
        await keyring.setPassword(service, account, secret);
        expect(await keyring.getPassword(service, account)).toBe(secret);
        const secondStore = await loadKeyringStore();
        expect(await secondStore.getPassword(service, account)).toBe(secret);
        expect(await keyring.findCredentials(service)).toEqual([{ account, password: secret }]);
      });
    } finally {
      expect(await keyring.deletePassword(service, account)).toBe(true);
      expect(await keyring.getPassword(service, account)).toBeNull();
    }
  });
});
