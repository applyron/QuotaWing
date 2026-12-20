const DEFAULT_VISIBLE_INTERVAL_MS = 30_000;
const DEFAULT_HIDDEN_INTERVAL_MS = 5 * 60_000;
const DEFAULT_FOCUS_DEBOUNCE_MS = 5_000;

type AdaptiveProcessObserverScheduler = {
  start: (options?: { visible?: boolean }) => void;
  setVisible: (visible: boolean) => void;
  focus: () => void;
  stop: () => void;
  shutdown: () => Promise<void>;
};

export function createAdaptiveProcessObserverScheduler({
  poll,
  visibleIntervalMs = DEFAULT_VISIBLE_INTERVAL_MS,
  hiddenIntervalMs = DEFAULT_HIDDEN_INTERVAL_MS,
  focusDebounceMs = DEFAULT_FOCUS_DEBOUNCE_MS,
  now = Date.now,
}: {
  poll: () => Promise<void>;
  visibleIntervalMs?: number;
  hiddenIntervalMs?: number;
  focusDebounceMs?: number;
  now?: () => number;
}): AdaptiveProcessObserverScheduler {
  let active = false;
  let closed = false;
  let visible = true;
  let timer: NodeJS.Timeout | null = null;
  let pollInProgress = false;
  let currentPoll: Promise<void> | null = null;
  let pollRequestedAfterCurrent = false;
  let lastPollStartedAt = Number.NEGATIVE_INFINITY;

  const clearScheduledPoll = () => {
    if (!timer) return;
    clearTimeout(timer);
    timer = null;
  };

  const scheduleNextPoll = () => {
    if (!active || pollInProgress) return;
    clearScheduledPoll();
    timer = setTimeout(
      () => {
        timer = null;
        void runPoll();
      },
      visible ? visibleIntervalMs : hiddenIntervalMs,
    );
    timer.unref?.();
  };

  const runPoll = async () => {
    if (!active) return;
    if (pollInProgress) {
      pollRequestedAfterCurrent = true;
      return;
    }

    clearScheduledPoll();
    pollInProgress = true;
    lastPollStartedAt = now();
    const operation = Promise.resolve().then(poll);
    currentPoll = operation;
    try {
      await operation;
    } finally {
      if (currentPoll === operation) currentPoll = null;
      pollInProgress = false;
      if (active && pollRequestedAfterCurrent) {
        pollRequestedAfterCurrent = false;
        void runPoll();
      } else if (active) {
        scheduleNextPoll();
      }
    }
  };

  return {
    start(options = {}) {
      if (closed) return;
      active = true;
      visible = options.visible ?? true;
      pollRequestedAfterCurrent = false;
      lastPollStartedAt = Number.NEGATIVE_INFINITY;
      clearScheduledPoll();
      void runPoll();
    },
    setVisible(nextVisible) {
      if (!active || visible === nextVisible) return;
      visible = nextVisible;
      clearScheduledPoll();
      if (!visible) {
        pollRequestedAfterCurrent = false;
        if (!pollInProgress) scheduleNextPoll();
        return;
      }

      if (now() - lastPollStartedAt >= focusDebounceMs) {
        if (pollInProgress) pollRequestedAfterCurrent = true;
        else void runPoll();
      } else if (!pollInProgress) {
        scheduleNextPoll();
      }
    },
    focus() {
      if (!active || now() - lastPollStartedAt < focusDebounceMs) return;
      clearScheduledPoll();
      if (pollInProgress) pollRequestedAfterCurrent = true;
      else void runPoll();
    },
    stop() {
      active = false;
      pollRequestedAfterCurrent = false;
      clearScheduledPoll();
    },
    async shutdown() {
      closed = true;
      active = false;
      pollRequestedAfterCurrent = false;
      clearScheduledPoll();
      await currentPoll?.catch(() => undefined);
    },
  };
}
