import { afterEach, describe, expect, it } from 'vitest';
import {
  isPackagedUiFixtureEnvironment,
  listPackagedFixtureAccounts,
} from '@/codex/packagedE2eFixture';

describe('Operational Neon UI contract', () => {
  const originalFixture = process.env.QUOTAWING_E2E_FIXTURE;

  afterEach(() => {
    if (originalFixture === undefined) delete process.env.QUOTAWING_E2E_FIXTURE;
    else process.env.QUOTAWING_E2E_FIXTURE = originalFixture;
  });

  it('keeps the deterministic fixture anonymous, token-free, and disabled by default', () => {
    delete process.env.QUOTAWING_E2E_FIXTURE;
    expect(isPackagedUiFixtureEnvironment()).toBe(false);
    const serialized = JSON.stringify(listPackagedFixtureAccounts());
    expect(listPackagedFixtureAccounts()).toHaveLength(12);
    expect(serialized).not.toMatch(/access_token|refresh_token|id_token|OPENAI_API_KEY/);
    expect(serialized).toContain('@example.invalid');
  });
});
