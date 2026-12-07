// @effect-diagnostics globalTimers:off - in-process bounded dispatcher for standalone Node.js Lightsail push delivery.

export interface InlinePushDispatcherOptions<T> {
  readonly label: string;
  readonly maxQueued?: number;
  readonly maxConcurrency?: number;
  readonly maxAttempts?: number;
  readonly baseRetryDelayMs?: number;
  readonly onError?: (error: unknown, job: T, attempt: number) => void;
  readonly scheduleTimer?: (fn: () => void, delayMs: number) => ReturnType<typeof setTimeout>;
}

export interface InlinePushDispatcher<T> {
  /** Attaches the async job processor once the Effect runtime finishes booting. */
  readonly setHandler: (handler: (job: T) => Promise<void>) => void;
  /** Enqueues a job; returns false when closed or at maxQueued capacity (drops newest safely). */
  readonly enqueue: (job: T) => boolean;
  /** Resolves once all currently queued and in-flight jobs settle. */
  readonly drain: () => Promise<void>;
  /** Stops accepting new jobs and cancels pending retry timers. */
  readonly close: () => void;
  readonly stats: () => {
    readonly queued: number;
    readonly inFlight: number;
    readonly dropped: number;
    readonly delivered: number;
    readonly failed: number;
  };
}

interface QueuedItem<T> {
  readonly job: T;
  readonly attempt: number;
}

/**
 * Bounded in-process async push queue replacing Cloudflare Queues in standalone Node.js mode.
 * Preserves backpressure (`maxQueued` / `maxConcurrency`) and retries transient failures.
 */
export function createInlinePushDispatcher<T>(
  options: InlinePushDispatcherOptions<T>,
): InlinePushDispatcher<T> {
  const maxQueued = options.maxQueued ?? 2_048;
  const maxConcurrency = Math.max(1, options.maxConcurrency ?? 16);
  const maxAttempts = Math.max(1, options.maxAttempts ?? 3);
  const baseRetryDelayMs = Math.max(1, options.baseRetryDelayMs ?? 500);
  const scheduleTimer =
    options.scheduleTimer ??
    ((fn, delayMs) => {
      const handle = setTimeout(fn, delayMs);
      handle.unref?.();
      return handle;
    });

  const queue: Array<QueuedItem<T>> = [];
  const retryTimers = new Set<ReturnType<typeof setTimeout>>();
  const drainWaiters = new Set<() => void>();
  let handler: ((job: T) => Promise<void>) | null = null;
  let inFlight = 0;
  let dropped = 0;
  let delivered = 0;
  let failed = 0;
  let closed = false;

  const notifyDrainIfIdle = () => {
    if (inFlight === 0 && queue.length === 0 && retryTimers.size === 0) {
      for (const resolve of drainWaiters) resolve();
      drainWaiters.clear();
    }
  };

  const pump = () => {
    if (closed || !handler) return;
    while (inFlight < maxConcurrency && queue.length > 0) {
      const next = queue.shift()!;
      inFlight += 1;
      const run = handler;
      void run(next.job).then(
        () => {
          inFlight -= 1;
          delivered += 1;
          pump();
          notifyDrainIfIdle();
        },
        (error: unknown) => {
          inFlight -= 1;
          options.onError?.(error, next.job, next.attempt);
          if (!closed && next.attempt < maxAttempts) {
            const delayMs = baseRetryDelayMs * 2 ** (next.attempt - 1);
            let timer: ReturnType<typeof setTimeout> | undefined;
            let fired = false;
            timer = scheduleTimer(() => {
              fired = true;
              if (timer !== undefined) retryTimers.delete(timer);
              if (closed) {
                notifyDrainIfIdle();
                return;
              }
              if (queue.length >= maxQueued) {
                dropped += 1;
                failed += 1;
                notifyDrainIfIdle();
                return;
              }
              queue.push({ job: next.job, attempt: next.attempt + 1 });
              pump();
            }, delayMs);
            if (!fired) retryTimers.add(timer);
          } else {
            failed += 1;
          }
          pump();
          notifyDrainIfIdle();
        },
      );
    }
  };

  return {
    setHandler(nextHandler) {
      handler = nextHandler;
      pump();
    },
    enqueue(job) {
      if (closed || queue.length >= maxQueued) {
        dropped += 1;
        return false;
      }
      queue.push({ job, attempt: 1 });
      pump();
      return true;
    },
    drain() {
      if (inFlight === 0 && queue.length === 0 && retryTimers.size === 0) {
        return Promise.resolve();
      }
      return new Promise<void>((resolve) => {
        drainWaiters.add(resolve);
      });
    },
    close() {
      closed = true;
      queue.length = 0;
      for (const timer of retryTimers) clearTimeout(timer);
      retryTimers.clear();
      notifyDrainIfIdle();
    },
    stats() {
      return {
        queued: queue.length,
        inFlight,
        dropped,
        delivered,
        failed,
      };
    },
  };
}
