import { describe, expect, it, vi } from 'vitest';
import { createAdaptiveProcessObserverScheduler } from '@/codex/adaptiveProcessObserverScheduler';

async function flushPromises() {
  await Promise.resolve();
  await Promise.resolve();
}

describe('adaptive process observer scheduler', () => {
  it('polls immediately, every 30 seconds while visible, and backs off while hidden', async () => {
    vi.useFakeTimers();
    const poll = vi.fn(async () => undefined);
    const scheduler = createAdaptiveProcessObserverScheduler({ poll });

    scheduler.start({ visible: true });
    await flushPromises();
    expect(poll).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(60_000);
    expect(poll).toHaveBeenCalledTimes(3);

    scheduler.setVisible(false);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(poll).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(240_000);
    expect(poll).toHaveBeenCalledTimes(4);

    scheduler.stop();
    vi.useRealTimers();
  });

  it('coalesces focus events for five seconds and never overlaps a pending poll', async () => {
    vi.useFakeTimers();
    let releasePoll: (() => void) | undefined;
    const poll = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          releasePoll = resolve;
        }),
    );
    const scheduler = createAdaptiveProcessObserverScheduler({ poll });

    scheduler.start({ visible: true });
    await flushPromises();
    scheduler.focus();
    scheduler.focus();
    expect(poll).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(5_000);
    scheduler.focus();
    expect(poll).toHaveBeenCalledTimes(1);

    releasePoll?.();
    await flushPromises();
    expect(poll).toHaveBeenCalledTimes(2);

    releasePoll?.();
    await flushPromises();
    scheduler.stop();
    vi.useRealTimers();
  });

  it('cancels pending timers when stopped', async () => {
    vi.useFakeTimers();
    const poll = vi.fn(async () => undefined);
    const scheduler = createAdaptiveProcessObserverScheduler({ poll });

    scheduler.start({ visible: true });
    await flushPromises();
    scheduler.stop();
    await vi.advanceTimersByTimeAsync(5 * 60_000);

    expect(poll).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it('drains the pending poll without allowing a queued focus poll or restart', async () => {
    vi.useFakeTimers();
    try {
      const resume = Promise.withResolvers<void>();
      const poll = vi.fn(() => resume.promise);
      const scheduler = createAdaptiveProcessObserverScheduler({ poll });
      scheduler.start();
      await flushPromises();
      await vi.advanceTimersByTimeAsync(5_000);
      scheduler.focus();
      let drained = false;
      const shutdown = scheduler.shutdown().then(() => {
        drained = true;
      });
      scheduler.start();
      scheduler.focus();
      scheduler.setVisible(false);
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      expect(drained).toBe(false);
      expect(poll).toHaveBeenCalledOnce();

      resume.resolve();
      await shutdown;
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      expect(drained).toBe(true);
      expect(poll).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });
});
