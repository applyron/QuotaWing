const KEYCHAIN_ERROR_CODE = 'ERR_KEYCHAIN_UNAVAILABLE';
const CREDENTIAL_KEY_CONFLICT_CODE = 'ERR_CREDENTIAL_KEY_CONFLICT';
const CREDENTIAL_DECRYPT_ERROR_CODE = 'ERR_CREDENTIAL_DECRYPT_FAILED';
const CREDENTIAL_DECRYPT_HINT_RELOGIN = 'HINT_RELOGIN';
const CREDENTIAL_DECRYPT_HINT_CLEAR_DATA = 'HINT_CLEAR_DATA';
const CODEX_ERROR_I18N_MAP: Record<string, string> = {
  CODEX_ACTIVATION_TRACKING_UNAVAILABLE: 'codex.errors.activationTrackingUnavailable',
  CODEX_ACTIVATION_IN_PROGRESS: 'codex.errors.activationInProgress',
  CODEX_ACTIVATION_FAILED: 'codex.errors.activationFailed',
  CODEX_ACTIVATION_TRANSACTION_CONFLICT: 'codex.bridge.result.state_uncertain',
  CODEX_SWITCH_TRANSACTION_CONFLICT: 'codex.bridge.result.state_uncertain',
  CODEX_SWITCH_TRANSACTION_STORE_UNAVAILABLE: 'codex.errors.accountStoreUnavailable',
  CODEX_PENDING_ACTIVATION_STORE_UNAVAILABLE: 'codex.errors.accountStoreUnavailable',
  CODEX_PENDING_ACTIVATION_INVALID: 'codex.bridge.result.state_uncertain',
  CODEX_CURRENT_SESSION_NOT_AVAILABLE: 'codex.errors.currentSessionUnavailable',
  CODEX_AUTH_FILE_NOT_FOUND: 'codex.errors.authFileNotFound',
  CODEX_ACCOUNT_NOT_FOUND: 'codex.errors.accountNotFound',
  CODEX_ACCOUNT_STORE_UNAVAILABLE: 'codex.errors.accountStoreUnavailable',
  CODEX_ACCOUNT_SAVE_FAILED: 'codex.errors.accountSaveFailed',
  CODEX_ACCOUNT_POOL_UNAVAILABLE: 'codex.errors.accountPoolUnavailable',
  CODEX_LOGIN_TIMEOUT: 'codex.errors.loginTimeout',
  CODEX_LOGIN_FAILED: 'codex.errors.loginFailed',
  CODEX_RELOGIN_IDENTITY_MISMATCH: 'codex.errors.reloginIdentityMismatch',
  ACTIVE_CODEX_ACCOUNT_DELETE_BLOCKED: 'codex.errors.deleteActiveBlocked',
};

type TranslateFn = {
  (key: string): string;
  (key: string, defaultValue: string): string;
  (key: string, options: Record<string, unknown>): string;
  (key: string, defaultValue: string, options: Record<string, unknown>): string;
};

type LocalizedErrorOptions = {
  fallbackKey?: string;
  fallbackOptions?: Record<string, unknown>;
};

const CREDENTIAL_DECRYPT_HINT_I18N_MAP: Record<string, string> = {
  [CREDENTIAL_DECRYPT_HINT_RELOGIN]: 'error.credentialDecryptHint.relogin',
  [CREDENTIAL_DECRYPT_HINT_CLEAR_DATA]: 'error.credentialDecryptHint.clearData',
};

function resolveCredentialDecryptMessage(hintCode: string | undefined, t: TranslateFn): string {
  const base = t('error.credentialDecryptFailed');
  if (!hintCode) {
    return base;
  }

  const hintKey = CREDENTIAL_DECRYPT_HINT_I18N_MAP[hintCode];
  if (!hintKey) {
    return base;
  }

  return `${base} ${t(hintKey)}`;
}

function resolveOfflineLikeMessage(rawMessage: string, t: TranslateFn): string | null {
  const normalized = rawMessage.toLowerCase();
  if (
    normalized.includes('failed to fetch') ||
    normalized.includes('network request failed') ||
    normalized.includes('internet disconnected') ||
    normalized.includes('net::err_internet_disconnected') ||
    normalized.includes('err_internet_disconnected') ||
    normalized.includes('offline')
  ) {
    return t('error.offline');
  }

  return null;
}

function resolveCodexMessage(rawMessage: string, t: TranslateFn): string | null {
  const [normalized, detail] = rawMessage.trim().split('|');
  const directKey = CODEX_ERROR_I18N_MAP[normalized];
  if (directKey) {
    if (normalized === 'CODEX_ACCOUNT_ALREADY_EXISTS' && detail) {
      return t('codex.errors.accountAlreadyExistsWithIdentity', { identity: detail });
    }
    return t(directKey);
  }

  if (normalized.includes('CODEX_LOGIN_TIMEOUT')) {
    return t('codex.errors.loginTimeout');
  }

  if (normalized.includes('CODEX_LOGIN_FAILED')) {
    return t('codex.errors.loginFailed');
  }

  return null;
}

function extractRawMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }

  if (typeof error === 'string') {
    return error;
  }

  if (error && typeof error === 'object' && 'message' in error) {
    return String((error as { message?: unknown }).message ?? '');
  }

  return '';
}

function resolveKnownMessage(rawMessage: string, t: TranslateFn): string | null {
  const [code, hint] = rawMessage.split('|');
  if (code === KEYCHAIN_ERROR_CODE) {
    return t('error.keychainUnavailable');
  }
  if (code === CREDENTIAL_KEY_CONFLICT_CODE) {
    return t('error.credentialKeyConflict');
  }
  if (code === CREDENTIAL_DECRYPT_ERROR_CODE) {
    return resolveCredentialDecryptMessage(hint, t);
  }
  const offlineMessage = resolveOfflineLikeMessage(rawMessage, t);
  if (offlineMessage) {
    return offlineMessage;
  }
  const codexMessage = resolveCodexMessage(rawMessage, t);
  if (codexMessage) {
    return codexMessage;
  }
  return null;
}

export function getLocalizedErrorMessage(
  error: unknown,
  t: TranslateFn,
  options?: LocalizedErrorOptions,
): string {
  const rawMessage = extractRawMessage(error);
  if (rawMessage) {
    const knownMessage = resolveKnownMessage(rawMessage, t);
    if (knownMessage) {
      return knownMessage;
    }
  }

  const fallbackKey = options?.fallbackKey ?? 'error.generic';
  return options?.fallbackOptions ? t(fallbackKey, options.fallbackOptions) : t(fallbackKey);
}
