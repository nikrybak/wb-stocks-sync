import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { Scheduler, systemTimers, type Timers } from "../src/services/scheduler.ts";
import { captureLogs } from "./support/fakes.ts";
import type { MemorySink } from "../src/logger/logger.ts";

class ManualTimers implements Timers {
  current = 0;
  pending: { callback: () => void; at: number } | undefined;
  readonly delays: number[] = [];

  setTimeout(callback: () => void, ms: number): unknown {
    this.delays.push(ms);
    this.pending = { callback, at: this.current + ms };
    return this.pending;
  }

  clearTimeout(handle: unknown): void {
    if (handle === this.pending) this.pending = undefined;
  }

  now(): number {
    return this.current;
  }

  fire(): void {
    const pending = this.pending;
    this.pending = undefined;
    if (pending === undefined) return;
    this.current = Math.max(this.current, pending.at);
    pending.callback();
  }
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

describe("Scheduler", () => {
  let logs: MemorySink;

  beforeEach(() => {
    logs = captureLogs();
  });

  it("runs at once and then keeps the interval from the start of each run", async () => {
    const timers = new ManualTimers();
    let runs = 0;
    const scheduler = new Scheduler(
      async () => {
        runs++;
        timers.current += 15_000;
      },
      60_000,
      timers,
    );
    scheduler.start();
    scheduler.start();
    await settle();
    assert.equal(runs, 1);
    assert.deepEqual(timers.delays, [45_000]);
    timers.fire();
    await settle();
    assert.equal(runs, 2);
    await scheduler.stop();
    assert.equal(timers.pending, undefined);
  });

  it("starts the next run right away when a run is longer than the interval", async () => {
    const timers = new ManualTimers();
    const scheduler = new Scheduler(
      async () => {
        timers.current += 90_000;
      },
      60_000,
      timers,
    );
    scheduler.start();
    await settle();
    assert.deepEqual(timers.delays, [0]);
    await scheduler.stop();
  });

  it("keeps going after a failed run", async () => {
    const timers = new ManualTimers();
    const scheduler = new Scheduler(() => Promise.reject(new Error("boom")), 1000, timers);
    scheduler.start();
    await settle();
    assert.match(logs.lines.join(), /scheduler.task_failed/);
    assert.equal(timers.delays.length, 1);
    await scheduler.stop();
  });

  it("waits for the current run on stop and does not schedule another", async () => {
    const timers = new ManualTimers();
    let release: () => void = () => undefined;
    const scheduler = new Scheduler(() => new Promise<void>((resolve) => (release = resolve)), 1000, timers);
    scheduler.start();
    const stopped = scheduler.stop();
    release();
    await stopped;
    await settle();
    assert.deepEqual(timers.delays, []);
  });

  it("system timers schedule and cancel", async () => {
    let fired = false;
    const handle = systemTimers.setTimeout(() => (fired = true), 1);
    systemTimers.clearTimeout(handle);
    await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal(fired, false);
    assert.ok(systemTimers.now() > 0);
  });
});
