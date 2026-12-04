import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { canRetry, holdAfter, spend, type AttemptOutcome } from "~/wb";

const answer = (status: number, headers: Record<string, string> = {}): AttemptOutcome => ({
  kind: "response",
  status,
  headers: new Headers(headers),
});
const limits = { maxRetries: 2, rateLimitMaxWaitMs: 90_000 };
const fresh = { failures: 0, rateLimitWaitedMs: 0 };

describe("retry policy", () => {
  it("waits for 429 as long as WB says, header by header", () => {
    assert.deepEqual(holdAfter(answer(429, { "X-Ratelimit-Retry": "60", "X-Ratelimit-Reset": "1" }), 0), {
      reason: "rate_limited",
      ms: 60_000,
    });
    assert.deepEqual(holdAfter(answer(429, { "Retry-After": "2" }), 0), { reason: "rate_limited", ms: 2000 });
    assert.deepEqual(holdAfter(answer(429, { "X-Ratelimit-Reset": "3" }), 0), { reason: "rate_limited", ms: 3000 });
    assert.deepEqual(holdAfter(answer(429, { "X-Ratelimit-Retry": "soon" }), 1), { reason: "rate_limited", ms: 2000 });
  });

  it("backs off exponentially on server and network errors up to the cap", () => {
    assert.deepEqual(holdAfter(answer(503), 0), { reason: "server_error", ms: 1000 });
    assert.deepEqual(holdAfter(answer(500), 3), { reason: "server_error", ms: 8000 });
    assert.deepEqual(holdAfter({ kind: "network", reason: "ECONNRESET" }, 10), { reason: "network_error", ms: 30_000 });
  });

  it("waits for the reset when the quota is used up", () => {
    assert.deepEqual(holdAfter(answer(204, { "X-Ratelimit-Remaining": "0", "X-Ratelimit-Reset": "5" }), 0), {
      reason: "quota_exhausted",
      ms: 5000,
    });
    assert.equal(holdAfter(answer(204, { "X-Ratelimit-Remaining": "0" }), 0), null);
    assert.equal(holdAfter(answer(200, { "X-Ratelimit-Remaining": "4", "X-Ratelimit-Reset": "5" }), 0), null);
    assert.equal(holdAfter(answer(400), 0), null);
  });

  it("retries 429 until the wait budget runs out, errors until the retry budget runs out", () => {
    const blocked = { reason: "rate_limited", ms: 60_000 } as const;
    assert.equal(canRetry(blocked, { failures: 99, rateLimitWaitedMs: 0 }, limits), true);
    assert.equal(canRetry(blocked, spend(fresh, blocked), limits), false);
    const failure = { reason: "server_error", ms: 1000 } as const;
    assert.equal(canRetry(failure, spend(spend(fresh, failure), failure), limits), false);
    assert.equal(canRetry(failure, spend(fresh, failure), limits), true);
    assert.equal(canRetry({ reason: "quota_exhausted", ms: 1000 }, fresh, limits), false);
    assert.equal(canRetry(null, fresh, limits), false);
  });
});
