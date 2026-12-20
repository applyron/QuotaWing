import { describe, expect, it } from 'vitest';
import { ensureFreshCodexLoginUrl } from '@/codex/codexLoginUrl';

describe('ensureFreshCodexLoginUrl', () => {
  it('leaves modern auth.openai.com authorize urls free of forced prompt parameters', () => {
    const result = new URL(
      ensureFreshCodexLoginUrl(
        'https://auth.openai.com/oauth/authorize?prompt=login&prompt[]=select_account&max_age[]=3600&state=opaque&login_hint=test@example.com',
      ),
    );

    expect(result.searchParams.get('prompt')).toBeNull();
    expect(result.searchParams.has('prompt[]')).toBe(false);
    expect(result.searchParams.has('max_age[]')).toBe(false);
    expect(result.searchParams.get('state')).toBe('opaque');
    expect(result.searchParams.get('max_age')).toBeNull();
    expect(result.searchParams.get('login_hint')).toBeNull();
  });

  it('sets a fresh login_hint when an explicit target email is provided', () => {
    const result = new URL(
      ensureFreshCodexLoginUrl(
        'https://auth.openai.com/oauth/authorize?prompt=%5Bselect_account%5D&max_age=3600&login_hint=old@example.com',
        { loginHintEmail: 'codex@example.com' },
      ),
    );

    expect(result.searchParams.get('prompt')).toBeNull();
    expect(result.searchParams.get('max_age')).toBeNull();
    expect(result.searchParams.get('login_hint')).toBe('codex@example.com');
  });
});
