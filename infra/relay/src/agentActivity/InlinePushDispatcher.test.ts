import { assert, describe, it } from "@effect/vitest";

import { createInlinePushDispatcher } from "./InlinePushDispatcher.ts";

describe("createInlinePushDispatcher", () => {
  it("buffers jobs until handler attaches, enforces concurrency, and retries transient failures", async () => {
    const scheduled: Array<() => void> = [];
    const seen: Array<string> = [];
    let active = 0;
    let maxSeenActive = 0;
    let flakyAttempts = 0;

    const dispatcher = createInlinePushDispatcher<string>({
      label: "test",
      maxQueued: 3,
      maxConcurrency: 2,
      maxAttempts: 3,
      baseRetryDelayMs: 10,
      scheduleTimer: (fn) => {
        scheduled.push(fn);
        return scheduled.length as unknown as ReturnType<typeof setTimeout>;
      },
    });

    assert.isTrue(dispatcher.enqueue("job-1"));
    assert.isTrue(dispatcher.enqueue("job-flaky"));
    assert.isTrue(dispatcher.enqueue("job-3"));
    assert.isFalse(dispatcher.enqueue("job-overflow"));
    assert.equal(dispatcher.stats().dropped, 1);

    dispatcher.setHandler(async (job) => {
      active += 1;
      maxSeenActive = Math.max(maxSeenActive, active);
      seen.push(job);
      try {
        if (job === "job-flaky" && flakyAttempts === 0) {
          flakyAttempts += 1;
          throw new Error("temporary 503");
        }
      } finally {
        active -= 1;
      }
    });

    const drainPromise = dispatcher.drain();
    // Flush microtasks until the retry timer is scheduled for job-flaky.
    await Promise.resolve();
    await Promise.resolve();
    assert.isAtMost(maxSeenActive, 2);
    assert.equal(scheduled.length, 1);
    scheduled.shift()!();

    await drainPromise;
    assert.deepEqual(dispatcher.stats(), {
      queued: 0,
      inFlight: 0,
      dropped: 1,
      delivered: 3,
      failed: 0,
    });
    assert.equal(seen.filter((j) => j === "job-flaky").length, 2);
  });

  it("stops accepting new jobs and clears pending retries on close", () => {
    const dispatcher = createInlinePushDispatcher<string>({
      label: "close-test",
      maxQueued: 2,
    });
    assert.isTrue(dispatcher.enqueue("a"));
    dispatcher.close();
    assert.isFalse(dispatcher.enqueue("b"));
    assert.equal(dispatcher.stats().queued, 0);
    assert.equal(dispatcher.stats().dropped, 1);
  });
});
