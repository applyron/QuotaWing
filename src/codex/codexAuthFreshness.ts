import { decodeJwtClaims, getCodexSessionIdentity } from './codexAuthClaims';
import type { CodexAuthFile } from './types';

const DEFAULT_CODEX_AUTH_REFRESH_MAX_AGE_MS = 8 * 60 * 60 * 1000;
const CODEX_AUTH_REFRESH_EXPIRY_WINDOW_MS = 15 * 60 * 1000;

type CodexGlobalAuthFreshnessDecision =
  'keep_global' | 'write_target' | 'identity_mismatch' | 'global_unusable' | 'target_unusable';

export function hasUsableCodexAuth(authFile: CodexAuthFile | null | undefined): boolean {
  if (!authFile) {
    return false;
  }

  if (authFile.OPENAI_API_KEY?.trim()) {
    return true;
  }

  return Boolean(
    authFile.tokens?.account_id &&
    authFile.tokens.access_token &&
    authFile.tokens.refresh_token &&
    authFile.tokens.id_token,
  );
}

function getCodexAuthLastRefreshMs(authFile: CodexAuthFile | null | undefined): number {
  const timestamp = authFile?.last_refresh ? Date.parse(authFile.last_refresh) : Number.NaN;
  return Number.isFinite(timestamp) ? timestamp : 0;
}

export function getCodexAccessTokenExpiryMs(
  authFile: CodexAuthFile | null | undefined,
): number | null {
  const exp = decodeJwtClaims(authFile?.tokens?.access_token)?.exp;
  return typeof exp === 'number' && Number.isFinite(exp) ? exp * 1000 : null;
}

function getCodexAuthFreshnessMs(
  authFile: CodexAuthFile | null | undefined,
  fallbackMs = 0,
): number {
  const accessTokenExpiryMs = getCodexAccessTokenExpiryMs(authFile);
  if (accessTokenExpiryMs !== null) {
    return accessTokenExpiryMs;
  }

  const lastRefreshMs = getCodexAuthLastRefreshMs(authFile);
  return lastRefreshMs > 0 ? lastRefreshMs : fallbackMs;
}

function isManagedChatGptCodexAuth(authFile: CodexAuthFile | null | undefined): boolean {
  if (!authFile?.tokens?.account_id) {
    return false;
  }

  return !authFile.OPENAI_API_KEY?.trim();
}

export function shouldRefreshCodexManagedAuth(
  authFile: CodexAuthFile | null | undefined,
  options?: { now?: number; maxAgeMs?: number },
): boolean {
  if (!hasUsableCodexAuth(authFile) || !isManagedChatGptCodexAuth(authFile)) {
    return false;
  }

  const now = options?.now ?? Date.now();
  const accessTokenExpiryMs = getCodexAccessTokenExpiryMs(authFile);
  if (accessTokenExpiryMs !== null) {
    return accessTokenExpiryMs - now <= CODEX_AUTH_REFRESH_EXPIRY_WINDOW_MS;
  }

  const lastRefreshMs = getCodexAuthLastRefreshMs(authFile);
  if (lastRefreshMs === 0) {
    return false;
  }

  const maxAgeMs = options?.maxAgeMs ?? DEFAULT_CODEX_AUTH_REFRESH_MAX_AGE_MS;
  return now - lastRefreshMs >= maxAgeMs;
}

function isSameCodexAuthIdentity(
  left: CodexAuthFile | null | undefined,
  right: CodexAuthFile | null | undefined,
): boolean {
  if (!left || !right) {
    return false;
  }

  if (left.tokens?.account_id || right.tokens?.account_id) {
    if (!left.tokens?.account_id || left.tokens.account_id !== right.tokens?.account_id)
      return false;
    const a = getCodexSessionIdentity(left);
    const b = getCodexSessionIdentity(right);
    if (a.member && b.member && a.member !== b.member) return false;
    if (!a.member && !b.member && a.user && b.user && a.user !== b.user) return false;
    if (a.workspace && b.workspace && a.workspace !== b.workspace) return false;
    return true;
  }

  if (left.OPENAI_API_KEY || right.OPENAI_API_KEY) {
    return Boolean(
      left.OPENAI_API_KEY?.trim() &&
      right.OPENAI_API_KEY?.trim() &&
      left.OPENAI_API_KEY === right.OPENAI_API_KEY,
    );
  }

  return false;
}

export function shouldReplaceStoredCodexAuth(input: {
  existingAuthFile: CodexAuthFile | null | undefined;
  nextAuthFile: CodexAuthFile | null | undefined;
  existingLastRefreshedAt?: number | null;
  nextLastRefreshedAt?: number | null;
}): boolean {
  const { existingAuthFile, nextAuthFile } = input;
  if (!hasUsableCodexAuth(nextAuthFile)) {
    return false;
  }

  if (!hasUsableCodexAuth(existingAuthFile)) {
    return true;
  }

  if (!isSameCodexAuthIdentity(existingAuthFile, nextAuthFile)) {
    return false;
  }

  const existingFreshness = getCodexAuthFreshnessMs(
    existingAuthFile,
    input.existingLastRefreshedAt ?? 0,
  );
  const nextFreshness = getCodexAuthFreshnessMs(nextAuthFile, input.nextLastRefreshedAt ?? 0);

  if (existingFreshness > 0 && nextFreshness === 0) {
    return false;
  }

  if (existingFreshness > 0 && nextFreshness > 0 && nextFreshness < existingFreshness) {
    return false;
  }

  return true;
}

function comparePositiveTimestamps(
  left: number | null | undefined,
  right: number | null | undefined,
): -1 | 0 | 1 | null {
  const normalizedLeft = typeof left === 'number' && left > 0 ? left : 0;
  const normalizedRight = typeof right === 'number' && right > 0 ? right : 0;
  if (normalizedLeft === 0 || normalizedRight === 0) {
    return null;
  }

  if (normalizedLeft > normalizedRight) {
    return 1;
  }

  if (normalizedLeft < normalizedRight) {
    return -1;
  }

  return 0;
}

export function decideCodexGlobalAuthFreshness(input: {
  globalAuthFile: CodexAuthFile | null | undefined;
  targetAuthFile: CodexAuthFile | null | undefined;
  globalMtimeMs?: number | null;
  targetLastRefreshedAt?: number | null;
}): CodexGlobalAuthFreshnessDecision {
  const { globalAuthFile, targetAuthFile } = input;
  if (!hasUsableCodexAuth(targetAuthFile)) {
    return 'target_unusable';
  }

  if (!hasUsableCodexAuth(globalAuthFile)) {
    return 'global_unusable';
  }

  if (!isSameCodexAuthIdentity(globalAuthFile, targetAuthFile)) {
    return 'identity_mismatch';
  }

  const expiryComparison = comparePositiveTimestamps(
    getCodexAccessTokenExpiryMs(globalAuthFile),
    getCodexAccessTokenExpiryMs(targetAuthFile),
  );
  if (expiryComparison === 1) {
    return 'keep_global';
  }
  if (expiryComparison === -1) {
    return 'write_target';
  }

  const lastRefreshComparison = comparePositiveTimestamps(
    getCodexAuthLastRefreshMs(globalAuthFile),
    getCodexAuthLastRefreshMs(targetAuthFile),
  );
  if (lastRefreshComparison === 1) {
    return 'keep_global';
  }
  if (lastRefreshComparison === -1) {
    return 'write_target';
  }

  const fallbackComparison = comparePositiveTimestamps(
    input.globalMtimeMs ?? null,
    input.targetLastRefreshedAt ?? null,
  );
  if (fallbackComparison === 1) {
    return 'keep_global';
  }
  if (fallbackComparison === -1) {
    return 'write_target';
  }

  return 'write_target';
}
