import {
  CodexAccountActivationResultSchema,
  CodexActivationRequestSchema,
  CodexActivationStatusSchema,
} from './schemas';
import type {
  CodexAccountActivationResult,
  CodexActivationRequest,
  CodexActivationStatus,
} from './types';

interface Dependencies {
  activate(request: CodexActivationRequest): Promise<CodexAccountActivationResult>;
  observe(request: CodexActivationRequest): Promise<CodexActivationStatus>;
  readPending(): string | null;
  writePending(value: string): void;
  clearPending(): void;
  transactionId(): string;
  wait(): Promise<void>;
}

export interface CodexActivationSnapshot {
  pending: CodexActivationRequest | null;
  uncertain: boolean;
  canRetry: boolean;
  trackingUnavailable: boolean;
  result: CodexAccountActivationResult | null;
  errorCode: string | null;
}

interface ActiveRequest {
  request: CodexActivationRequest;
  promise: Promise<CodexAccountActivationResult>;
  resolve(result: CodexAccountActivationResult): void;
  reject(error: Error): void;
  observing: boolean;
  sending: boolean;
}

/** One renderer-wide operation survives navigation; only its non-secret IDs survive reload. */
export class CodexActivationController {
  private readonly listeners = new Set<() => void>();
  private active: ActiveRequest | null = null;
  private snapshot: CodexActivationSnapshot = {
    pending: null,
    uncertain: false,
    canRetry: false,
    trackingUnavailable: false,
    result: null,
    errorCode: null,
  };

  constructor(private readonly dependencies: Dependencies) {
    try {
      const saved = dependencies.readPending();
      if (saved) {
        this.snapshot.pending = CodexActivationRequestSchema.parse(JSON.parse(saved));
        this.snapshot.uncertain = true;
      }
    } catch {
      this.snapshot.trackingUnavailable = true;
    }
  }

  getSnapshot = (): CodexActivationSnapshot => this.snapshot;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  activate(accountId: string): Promise<CodexAccountActivationResult> {
    if (this.snapshot.trackingUnavailable) {
      return Promise.reject(new Error('CODEX_ACTIVATION_TRACKING_UNAVAILABLE'));
    }
    if (this.snapshot.pending) {
      return this.snapshot.pending.accountId === accountId
        ? this.resume()
        : Promise.reject(new Error('CODEX_ACTIVATION_IN_PROGRESS'));
    }
    const request = CodexActivationRequestSchema.parse({
      accountId,
      transactionId: this.dependencies.transactionId(),
    });
    try {
      // Fail before mutation if reload would lose the operation's identity.
      this.dependencies.writePending(JSON.stringify(request));
    } catch {
      return Promise.reject(new Error('CODEX_ACTIVATION_TRACKING_UNAVAILABLE'));
    }
    const active = this.createActive(request);
    this.publish({
      pending: request,
      uncertain: false,
      canRetry: false,
      result: null,
      errorCode: null,
    });
    void this.send(active);
    return active.promise;
  }

  resume(): Promise<CodexAccountActivationResult> {
    if (this.active) return this.active.promise;
    if (!this.snapshot.pending) return Promise.reject(new Error('CODEX_ACTIVATION_NOT_PENDING'));
    const active = this.createActive(this.snapshot.pending);
    // Reload only observes. It never repeats the user's activation automatically.
    void this.observe(active);
    return active.promise;
  }

  retry(): Promise<CodexAccountActivationResult> {
    const active = this.active;
    if (!active || !this.snapshot.canRetry || active.sending) {
      return Promise.reject(new Error('CODEX_ACTIVATION_IN_PROGRESS'));
    }
    this.publish({ canRetry: false });
    // An explicit user retry keeps the same target and idempotency identity.
    void this.send(active);
    return active.promise;
  }

  private createActive(request: CodexActivationRequest): ActiveRequest {
    const deferred = Promise.withResolvers<CodexAccountActivationResult>();
    const active = { request, ...deferred, observing: false, sending: false };
    this.active = active;
    return active;
  }

  private async send(active: ActiveRequest): Promise<void> {
    active.sending = true;
    try {
      const result = CodexAccountActivationResultSchema.parse(
        await this.dependencies.activate(active.request),
      );
      if (
        result.transactionId !== active.request.transactionId ||
        result.account.id !== active.request.accountId
      ) {
        throw new Error('CODEX_ACTIVATION_RESPONSE_MISMATCH');
      }
      this.finish(active, result);
    } catch {
      if (this.active !== active) return;
      this.publish({ uncertain: true });
      void this.observe(active);
    } finally {
      active.sending = false;
    }
  }

  private async observe(active: ActiveRequest): Promise<void> {
    if (active.observing) return;
    active.observing = true;
    while (this.active === active) {
      try {
        const status = CodexActivationStatusSchema.parse(
          await this.dependencies.observe(active.request),
        );
        if (this.active !== active) return;
        if (
          status.transactionId !== active.request.transactionId ||
          status.accountId !== active.request.accountId
        ) {
          throw new Error('CODEX_ACTIVATION_RESPONSE_MISMATCH');
        }
        if (status.state === 'completed') {
          if (
            status.result.transactionId !== active.request.transactionId ||
            status.result.account.id !== active.request.accountId
          ) {
            throw new Error('CODEX_ACTIVATION_RESPONSE_MISMATCH');
          }
          this.finish(active, status.result);
          return;
        }
        if (status.state === 'failed') {
          this.finish(active, null, status.errorCode);
          return;
        }
        this.publish({
          uncertain: status.state === 'unknown',
          canRetry: status.state === 'unknown' && !active.sending,
        });
      } catch {
        if (this.active !== active) return;
        this.publish({ uncertain: true, canRetry: false });
      }
      if (this.active === active) await this.dependencies.wait();
    }
  }

  private finish(
    active: ActiveRequest,
    result: CodexAccountActivationResult | null,
    errorCode?: string,
  ): void {
    if (this.active !== active) return;
    try {
      this.dependencies.clearPending();
    } catch {
      // A stale ID is safe on reload: observing a terminal operation cannot write auth.
    }
    this.active = null;
    this.publish({
      pending: null,
      uncertain: false,
      canRetry: false,
      result,
      errorCode: errorCode ?? null,
    });
    if (result) active.resolve(result);
    else active.reject(new Error(errorCode ?? 'CODEX_ACTIVATION_FAILED'));
  }

  private publish(change: Partial<CodexActivationSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...change };
    this.listeners.forEach((listener) => listener());
  }
}
