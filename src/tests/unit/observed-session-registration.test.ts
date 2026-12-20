import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  getPackagedFixtureStatus,
  listPackagedFixtureAccounts,
} from '../../codex/packagedE2eFixture';
import type { CodexAuthFile } from '../../codex/types';

const store = vi.hoisted(() => ({ getByIdentityKey: vi.fn(), upsertAccount: vi.fn() }));
vi.mock('../../codex/codexAccountStore', () => ({ CodexAccountStore: store }));
vi.mock('../../utils/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import {
  ensureCurrentDefaultSessionStored,
  syncCurrentSessionIntoPool,
} from '../../codex/codexAdapter/accountPool';

const account = { ...listPackagedFixtureAccounts()[0], workspace: null };
const authFile: CodexAuthFile = {
  auth_mode: 'chatgpt',
  OPENAI_API_KEY: null,
  last_refresh: null,
  tokens: { account_id: account.accountId, id_token: '', access_token: '', refresh_token: '' },
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe('observed global session registration boundary', () => {
  it('does not register an unknown global session during status or auth observation', async () => {
    store.getByIdentityKey.mockResolvedValue(null);
    await syncCurrentSessionIntoPool(getPackagedFixtureStatus(), authFile);
    await ensureCurrentDefaultSessionStored(authFile);
    expect(store.upsertAccount).not.toHaveBeenCalled();
  });

  it('refreshes an existing account without adding a separate record or losing its label', async () => {
    store.getByIdentityKey.mockResolvedValue({ ...account, label: 'Preserve label' });
    store.upsertAccount.mockResolvedValue(account);
    await syncCurrentSessionIntoPool(getPackagedFixtureStatus(), authFile);
    await ensureCurrentDefaultSessionStored(authFile);
    expect(store.upsertAccount).toHaveBeenCalledTimes(2);
    for (const [input] of store.upsertAccount.mock.calls) {
      expect(input).toMatchObject({
        existingId: account.id,
        label: 'Preserve label',
        authOperationType: 'refresh',
      });
    }
  });
});
