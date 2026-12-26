import { CodexAccountStore } from '../codexAccountStore';
import { getCodexRecordIdentityKey } from '../codexIdentity';
import { readCodexAuthFile, decodeJwtClaims } from '../codexAuth';
import { getLiveCodexAccountIdentityKey } from '../codexAdapter/accountIdentity';
import { readPendingCodexActivation } from '../codexAdapter/pendingActivation';
import { readCachedStatus, writeCachedStatus } from '../codexAdapter/status';
import type { CodexAccountRecord } from '../types';
import type { Scope } from './tasks';
import type { QuotaSink } from './quota';

export function matchesActiveProfile(active: CodexAccountRecord) {
  return (
    active.isActive &&
    getLiveCodexAccountIdentityKey({
      authFile: readCodexAuthFile(),
      planType: active.snapshot?.session.planType,
    }) === getCodexRecordIdentityKey(active)
  );
}

export function matchesDesktopAccount(scope: Scope, active: CodexAccountRecord) {
  if (
    !active.isActive ||
    active.snapshot?.session.state !== 'ready' ||
    scope.workspace !== active.accountId
  )
    return false;
  const authFile = readCodexAuthFile();
  const claims = decodeJwtClaims(authFile?.tokens?.id_token)?.['https://api.openai.com/auth'];
  if (
    !claims ||
    typeof claims !== 'object' ||
    !('chatgpt_user_id' in claims) ||
    claims.chatgpt_user_id !== scope.account
  )
    return false;
  return (
    getLiveCodexAccountIdentityKey({ authFile, planType: active.snapshot.session.planType }) ===
    getCodexRecordIdentityKey(active)
  );
}
export function quotaPublisher(onUpdate: () => void): QuotaSink {
  return async (scope, reading, current) => {
    const active = await CodexAccountStore.getActiveAccount();
    if (
      !active ||
      !current() ||
      !matchesDesktopAccount(scope, active) ||
      (await readPendingCodexActivation())
    )
      return;
    const expectedIdentityKey = getCodexRecordIdentityKey(active);
    const guard = () => current() && matchesDesktopAccount(scope, active);
    const saved = await CodexAccountStore.updateQuotaSnapshot({
      id: active.id,
      expectedIdentityKey,
      ...reading,
      guard,
    });
    if (!saved?.snapshot || !guard()) return;
    const cached = readCachedStatus();
    if (
      cached?.liveAccountIdentityKey === expectedIdentityKey &&
      cached.lastUpdatedAt <= reading.lastUpdatedAt
    ) {
      const fields = {
        quota: saved.snapshot.quota,
        quotaByLimitId: saved.snapshot.quotaByLimitId,
        lastUpdatedAt: saved.snapshot.lastUpdatedAt,
      };
      writeCachedStatus({
        ...cached,
        ...fields,
        runtimes: cached.runtimes.map((r) =>
          r.liveAccountIdentityKey === expectedIdentityKey ? { ...r, ...fields } : r,
        ),
      });
    }
    onUpdate();
  };
}
