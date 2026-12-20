import { describe, expect, it } from 'vitest';

import { isTerminalCodexAuthError } from '../../codex/codexAuthErrors';

describe('isTerminalCodexAuthError', () => {
  it('treats genuinely dead refresh-token signals as terminal', () => {
    expect(isTerminalCodexAuthError(new Error('token_revoked'))).toBe(true);
    expect(isTerminalCodexAuthError(new Error('token_invalidated: session ended'))).toBe(true);
    expect(isTerminalCodexAuthError(new Error('invalid_grant'))).toBe(true);
    expect(isTerminalCodexAuthError(new Error('authentication_error: bad credentials'))).toBe(true);
    expect(isTerminalCodexAuthError(new Error('Unauthorized'))).toBe(true);
    expect(isTerminalCodexAuthError(new Error('CODEX_AUTH_FILE_NOT_FOUND'))).toBe(true);
    expect(isTerminalCodexAuthError(new Error('CODEX_STORED_AUTH_REQUIRES_LOGIN'))).toBe(true);
    expect(isTerminalCodexAuthError(new Error('ERR_CREDENTIAL_DECRYPT_FAILED|HINT_RELOGIN'))).toBe(
      true,
    );
  });

  it('does not treat transient or unrelated errors as terminal', () => {
    expect(isTerminalCodexAuthError(new Error('Request timed out after 8000ms'))).toBe(false);
    expect(isTerminalCodexAuthError(new Error('ECONNRESET'))).toBe(false);
    expect(isTerminalCodexAuthError(new Error('socket hang up'))).toBe(false);
    // A generic OpenAI validation error (bad params, rate limiting, etc.) is not
    // an auth-invalidation signal by itself.
    expect(isTerminalCodexAuthError(new Error('invalid_request_error: missing field'))).toBe(false);
    // A stray "401" substring inside an unrelated message must not trigger a relogin.
    expect(isTerminalCodexAuthError(new Error('proxy on port 40100 refused connection'))).toBe(
      false,
    );
    expect(isTerminalCodexAuthError('not an error')).toBe(false);
  });
});
