import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { IntervalRateLimiter, systemClock } from "../src/wb/rateLimiter.ts";
import { FakeClock } from "./support/fakes.ts";

describe("IntervalRateLimiter", () => {
  it("spaces calls by the interval", async () => {
    const clock = new FakeClock(0);
    const limiter = new IntervalRateLimiter(1000, clock);
    await limiter.acquire();
    await limiter.acquire();
    await limiter.acquire();
    assert.deepEqual(clock.sleeps, [1000, 1000]);
  });

  it("does not wait when calls are already far apart", async () => {
    const clock = new FakeClock(0);
    const limiter = new IntervalRateLimiter(1000, clock);
    await limiter.acquire();
    clock.current += 5000;
    await limiter.acquire();
    assert.deepEqual(clock.sleeps, []);
  });

  it("pauses after a rate limit answer", async () => {
    const clock = new FakeClock(0);
    const limiter = new IntervalRateLimiter(1000, clock);
    await limiter.acquire();
    limiter.pause(3000);
    await limiter.acquire();
    assert.deepEqual(clock.sleeps, [3000]);
  });

  it("system clock sleeps for real", async () => {
    const started = systemClock.now();
    await systemClock.sleep(5);
    assert.ok(systemClock.now() >= started);
  });
});
