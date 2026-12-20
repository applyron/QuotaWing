import { CodexPendingRuntimeApplySchema } from '../schemas';
import type { CodexPendingRuntimeApply } from '../types';
import { getLocalCodexSetting, setLocalCodexSetting } from './localSettings';

const PENDING_CODEX_ACTIVATION_KEY = 'codex.pendingActivation';

function parsePendingActivation(value: unknown): CodexPendingRuntimeApply | null {
  const parsed = CodexPendingRuntimeApplySchema.nullable().safeParse(value);
  if (!parsed.success) throw new Error('CODEX_PENDING_ACTIVATION_INVALID');
  return parsed.data;
}

export async function readPendingCodexActivation(): Promise<CodexPendingRuntimeApply | null> {
  let value: unknown;
  try {
    value = getLocalCodexSetting(PENDING_CODEX_ACTIVATION_KEY, null, { strict: true });
  } catch (error) {
    throw new Error(
      error instanceof SyntaxError
        ? 'CODEX_PENDING_ACTIVATION_INVALID'
        : 'CODEX_PENDING_ACTIVATION_STORE_UNAVAILABLE',
      { cause: error },
    );
  }
  return parsePendingActivation(value);
}

export async function writePendingCodexActivation(
  value: CodexPendingRuntimeApply | null,
): Promise<void> {
  const parsed = parsePendingActivation(value);
  try {
    setLocalCodexSetting(PENDING_CODEX_ACTIVATION_KEY, parsed, { strict: true });
  } catch (error) {
    throw new Error('CODEX_PENDING_ACTIVATION_STORE_UNAVAILABLE', { cause: error });
  }
}
