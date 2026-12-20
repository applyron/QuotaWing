import { CodexService } from '../codex/service';
import { logger } from '../utils/logger';
import { ServiceHealthRegistry } from './ServiceHealthRegistry';
import type { CodexMonitorUpdateEvent } from '../codex/codexMonitorUpdateEvent';

export class CodexMonitorService {
  private static intervalId: NodeJS.Timeout | null = null;
  private static readonly POLL_INTERVAL_MS = 1000 * 60 * 5;
  private static readonly DEBOUNCE_TIME_MS = 10000;
  private static lastFocusTime = 0;
  private static isPolling = false;
  private static refreshPoolRequested = false;
  private static acceptingWork = true;
  private static activePoll: Promise<void> | null = null;
  private static publishUpdate: ((event: CodexMonitorUpdateEvent) => void) | null = null;

  static resetStateForTesting() {
    this.lastFocusTime = 0;
    this.isPolling = false;
    this.publishUpdate = null;
    this.stop();
    this.acceptingWork = true;
    this.activePoll = null;
  }

  static start(publishUpdate?: (event: CodexMonitorUpdateEvent) => void) {
    if (!this.acceptingWork || this.intervalId) {
      return;
    }

    this.publishUpdate = publishUpdate ?? null;

    logger.info('Starting CodexMonitorService...');
    ServiceHealthRegistry.markStarting('codex_monitor', 'Preparing Codex monitor.');
    this.lastFocusTime = Date.now();

    void this.poll().catch((error) => logger.error('Initial Codex monitor poll failed', error));
    this.startInterval();
  }

  static stop() {
    if (!this.intervalId) {
      return;
    }

    clearInterval(this.intervalId);
    this.intervalId = null;
    logger.info('Stopped CodexMonitorService');
    ServiceHealthRegistry.markIdle('codex_monitor', null);
  }

  static async handleAppFocus() {
    if (!this.acceptingWork) return;
    const now = Date.now();

    if (this.isPolling) {
      logger.info('CodexMonitor: App focused, but polling is already in progress. Skipping.');
      return;
    }

    if (now - this.lastFocusTime < this.DEBOUNCE_TIME_MS) {
      logger.info('CodexMonitor: App focused, skipping poll (debounce active).');
      return;
    }

    logger.info('CodexMonitor: App focused, triggering immediate poll...');
    this.lastFocusTime = now;

    await this.poll(false).catch((error) => {
      logger.error('CodexMonitor: Focus poll failed', error);
    });
  }

  private static startInterval() {
    if (!this.acceptingWork) return;
    if (this.intervalId) {
      clearInterval(this.intervalId);
    }

    this.intervalId = setInterval(() => {
      void this.poll().catch((error) => logger.error('Scheduled Codex monitor poll failed', error));
    }, this.POLL_INTERVAL_MS);
  }

  static poll(refreshPool = true): Promise<void> {
    if (!this.acceptingWork) return Promise.resolve();
    // A scheduled tick during a focus probe promotes that probe to a full pass.
    if (refreshPool) this.refreshPoolRequested = true;
    if (this.isPolling) return this.activePoll ?? Promise.resolve();
    this.refreshPoolRequested = refreshPool;
    this.isPolling = true;
    const operation = this.executePoll();
    this.activePoll = operation;
    return operation.finally(() => {
      this.isPolling = false;
      if (this.activePoll === operation) this.activePoll = null;
    });
  }

  static async shutdown(): Promise<void> {
    this.acceptingWork = false;
    this.stop();
    await this.activePoll?.catch(() => undefined);
    this.publishUpdate = null;
    ServiceHealthRegistry.markIdle('codex_monitor', null);
  }

  private static async executePoll(): Promise<void> {
    try {
      logger.info('CodexMonitor: Refreshing Codex status...');
      const currentStatus = await CodexService.getCurrentStatus({
        refresh: true,
      });

      if (!currentStatus.installation.available) {
        logger.info('CodexMonitor: Global Codex CLI is unavailable; skipping account refresh.');
        ServiceHealthRegistry.markUnsupported(
          'codex_monitor',
          'Global Codex CLI is unavailable on this device.',
        );
        this.emitUpdate('unsupported');
        return;
      }

      if (!this.refreshPoolRequested) {
        this.emitUpdate('refreshed');
        return;
      }
      logger.info('CodexMonitor: Refreshing Codex account pool snapshots...');
      const accounts = await CodexService.refreshAllCodexAccounts({
        background: true,
        refreshStaleTokens: true,
        allowActiveBusyTempProbe: true,
      });
      if (
        accounts.some(
          ({ snapshot }) => snapshot?.session.state === 'ready' && snapshot.quota?.stale,
        )
      ) {
        ServiceHealthRegistry.markDegraded(
          'codex_monitor',
          'Some account quotas could not be refreshed.',
        );
      } else {
        ServiceHealthRegistry.markReady('codex_monitor', 'Codex monitor is healthy.');
      }
      this.emitUpdate('refreshed');
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Codex monitor refresh failed.';
      ServiceHealthRegistry.markError('codex_monitor', message);
      this.emitUpdate('failed');
      throw error;
    }
  }

  private static emitUpdate(outcome: CodexMonitorUpdateEvent['outcome']): void {
    try {
      this.publishUpdate?.({ outcome, occurredAt: Date.now() });
    } catch (error) {
      logger.error('CodexMonitor: Failed to publish renderer update', error);
    }
  }
}
