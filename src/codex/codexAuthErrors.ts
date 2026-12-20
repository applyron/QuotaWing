// Only match substrings that OpenAI's Codex backend uses specifically for a dead
// refresh token (see RefreshTokenFailedReason::{Expired,Exhausted,Revoked} upstream).
// Bare "401"/"compact"/"invalid_request_error" were removed: they also show up on
// transient network/timeout failures and generic non-auth API validation errors,
// which previously caused healthy accounts to be misclassified as needing a full relogin.
export function isTerminalCodexAuthError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }

  const message = error.message.toLowerCase();
  return (
    error.message.startsWith('ERR_CREDENTIAL_DECRYPT_FAILED') ||
    error.message === 'CODEX_AUTH_FILE_NOT_FOUND' ||
    error.message === 'CODEX_STORED_AUTH_REQUIRES_LOGIN' ||
    message.includes('token_revoked') ||
    message.includes('token_invalidated') ||
    message.includes('invalid_grant') ||
    message.includes('authentication_error') ||
    message.includes('unauthorized')
  );
}
