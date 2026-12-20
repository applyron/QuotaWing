import type {
  CodexAccountActivationResult,
  CodexActivationRequest,
  CodexActivationStatus,
} from './types';

interface Entry {
  accountId: string;
  promise: Promise<CodexAccountActivationResult>;
  status: CodexActivationStatus;
}

// Match the coordinator's replay retention; active requests are never evicted.
const MAX_SETTLED_REQUESTS = 128;

export class CodexActivationRequests {
  private readonly entries = new Map<string, Entry>();

  run(
    request: CodexActivationRequest,
    action: () => Promise<CodexAccountActivationResult>,
  ): Promise<CodexAccountActivationResult> {
    const existing = this.entries.get(request.transactionId);
    if (existing) {
      return existing.accountId === request.accountId
        ? existing.promise
        : Promise.reject(new Error('CODEX_ACTIVATION_TRANSACTION_CONFLICT'));
    }
    const promise = Promise.resolve().then(action);
    const entry: Entry = {
      accountId: request.accountId,
      promise,
      status: { ...request, state: 'pending' },
    };
    this.entries.set(request.transactionId, entry);
    void promise.then(
      (result) => {
        entry.status = { ...request, state: 'completed', result };
        this.prune();
      },
      (error: unknown) => {
        const message = error instanceof Error ? error.message : '';
        entry.status = {
          ...request,
          state: 'failed',
          errorCode: /^CODEX_[A-Z_]+$/.test(message) ? message : 'CODEX_ACTIVATION_FAILED',
        };
        this.prune();
      },
    );
    return promise;
  }

  observe(request: CodexActivationRequest): CodexActivationStatus {
    const entry = this.entries.get(request.transactionId);
    if (!entry) return { ...request, state: 'unknown' };
    if (entry.accountId !== request.accountId) {
      return { ...request, state: 'failed', errorCode: 'CODEX_ACTIVATION_TRANSACTION_CONFLICT' };
    }
    return structuredClone(entry.status);
  }

  private prune(): void {
    const settled = [...this.entries].filter(([, entry]) => entry.status.state !== 'pending');
    for (const [transactionId] of settled.slice(0, -MAX_SETTLED_REQUESTS)) {
      this.entries.delete(transactionId);
    }
  }
}
