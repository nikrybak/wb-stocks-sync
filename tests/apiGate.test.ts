import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { systemClock } from "../src/shared/clock.ts";
import { ApiGate } from "../src/wb/apiGate.ts";
import { FakeClock } from "./support/fakes.ts";

describe("ApiGate", () => {
  it("spaces requests by the interval", async () => {
    const clock = new FakeClock(0);
    const gate = new ApiGate("marketplace", 1000, clock);
    (await gate.acquire())();
    (await gate.acquire())();
    (await gate.acquire())();
    assert.deepEqual(clock.sleeps, [1000, 1000]);
  });

  it("does not wait when requests are already far apart", async () => {
    const clock = new FakeClock(0);
    const gate = new ApiGate("marketplace", 1000, clock);
    (await gate.acquire())();
    clock.current += 5000;
    (await gate.acquire())();
    assert.deepEqual(clock.sleeps, []);
  });

  it("keeps one request in flight and serves the queue in order", async () => {
    const gate = new ApiGate("marketplace", 0, new FakeClock(0));
    const first = await gate.acquire();
    const order: string[] = [];
    const second = gate.acquire().then((release) => {
      order.push("second");
      release();
    });
    const third = gate.acquire().then((release) => {
      order.push("third");
      release();
    });
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(order, []);
    assert.deepEqual([gate.state().busy, gate.state().queued], [true, 2]);
    first();
    await Promise.all([second, third]);
    assert.deepEqual(order, ["second", "third"]);
    assert.deepEqual([gate.state().busy, gate.state().queued, gate.state().requests], [false, 0, 3]);
  });

  it("holds every next request after a block and reports it", async () => {
    const clock = new FakeClock(0);
    const gate = new ApiGate("marketplace", 1000, clock);
    (await gate.acquire())();
    assert.equal(gate.hold("rate_limited", 60_000), "1970-01-01T00:01:00.000Z");
    gate.hold("quota_exhausted", 1000);
    assert.deepEqual(gate.state(), {
      name: "marketplace",
      intervalMs: 1000,
      queued: 0,
      busy: false,
      requests: 1,
      heldUntil: "1970-01-01T00:01:00.000Z",
      holdReason: "rate_limited",
      holds: { quota_exhausted: 1, rate_limited: 1, server_error: 0, network_error: 0 },
    });
    (await gate.acquire())();
    assert.deepEqual(clock.sleeps, [60_000]);
    assert.deepEqual([gate.state().heldUntil, gate.state().holdReason], [null, null]);
  });

  it("system clock sleeps for real", async () => {
    const started = systemClock.now();
    await systemClock.sleep(5);
    assert.ok(systemClock.now() >= started);
  });
});
