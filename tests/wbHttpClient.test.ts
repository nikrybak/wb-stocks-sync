import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";

import type { MemorySink } from "~/logger";
import { ApiGate, WbApiError, WbHttpClient } from "~/wb";

import { captureLogs, FakeClock, FakeWb, reply } from ".";

const TOKEN = "secret-token";

function client(wb: FakeWb, clock: FakeClock, maxRetries = 3) {
  return new WbHttpClient({
    baseUrl: "https://wb.test",
    token: TOKEN,
    timeoutMs: 1000,
    limits: { maxRetries, rateLimitMaxWaitMs: 60_000 },
    gate: new ApiGate("test", 0, clock),
    fetchFn: wb.fetch,
    clock,
  });
}

describe("WbHttpClient", () => {
  let logs: MemorySink;
  let clock: FakeClock;

  beforeEach(() => {
    logs = captureLogs();
    clock = new FakeClock();
  });

  it("sends the token and JSON body and returns the parsed answer", async () => {
    const wb = new FakeWb().on("POST", "/x", reply(200, { ok: true }));
    const result = await client(wb, clock).post<{ ok: boolean }>("/x", { a: 1 });
    assert.deepEqual(result, { status: 200, body: { ok: true } });
    const [request] = wb.requests;
    assert.ok(request);
    assert.equal(request.headers.authorization, TOKEN);
    assert.equal(request.headers["content-type"], "application/json");
    assert.deepEqual(request.body, { a: 1 });
  });

  it("logs every request and response in full but masks the token", async () => {
    const wb = new FakeWb().on("GET", "/x", reply(200, { value: 42 }, { "X-Ratelimit-Remaining": "0" }));
    await client(wb, clock).get("/x");
    const entries = logs.entries();
    assert.deepEqual(
      entries.map((entry) => entry.message),
      ["wb.request", "wb.response"],
    );
    const [request, response] = entries;
    assert.ok(request && response);
    assert.deepEqual((request.headers as Record<string, string>).Authorization, "***");
    assert.deepEqual(response.body, { value: 42 });
    assert.equal((response.headers as Record<string, string>)["x-ratelimit-remaining"], "0");
    assert.ok(!logs.lines.join("\n").includes(TOKEN));
  });

  it("waits as told by X-Ratelimit-Retry on 429 and retries", async () => {
    const wb = new FakeWb().on(
      "GET",
      "/x",
      reply(429, { title: "too many" }, { "X-Ratelimit-Retry": "2" }),
      reply(200, []),
    );
    const result = await client(wb, clock).get("/x");
    assert.equal(result.status, 200);
    assert.equal(wb.requests.length, 2);
    assert.deepEqual(clock.sleeps, [2000]);
  });

  it("keeps waiting out WB blocks beyond the error retry budget", async () => {
    const blocked = reply(429, { title: "too many requests" }, { "X-Ratelimit-Retry": "20" });
    const wb = new FakeWb().on("GET", "/x", blocked, blocked, blocked, reply(200, { ok: true }));
    const result = await client(wb, clock, 0).get("/x");
    assert.deepEqual(result.body, { ok: true });
    assert.deepEqual(clock.sleeps, [20_000, 20_000, 20_000]);
    assert.equal(logs.entries().filter((entry) => entry.message === "wb.hold").length, 3);
  });

  it("gives up on a block longer than the wait budget", async () => {
    const wb = new FakeWb().always(
      "GET",
      "/x",
      reply(429, { title: "too many requests" }, { "X-Ratelimit-Retry": "61" }),
    );
    await assert.rejects(client(wb, clock).get("/x"), { status: 429, code: "HTTP_429" });
    assert.equal(wb.requests.length, 1);
  });

  it("waits for the quota reset before the next request", async () => {
    const wb = new FakeWb().always(
      "GET",
      "/x",
      reply(200, [], { "X-Ratelimit-Remaining": "0", "X-Ratelimit-Reset": "3" }),
    );
    const http = client(wb, clock);
    await http.get("/x");
    await http.get("/x");
    assert.deepEqual(clock.sleeps, [3000]);
  });

  it("backs off exponentially on server errors", async () => {
    const wb = new FakeWb().on("GET", "/x", reply(502, "bad gateway"), reply(500), reply(429), reply(204));
    const result = await client(wb, clock).get("/x");
    assert.equal(result.status, 204);
    assert.equal(result.body, null);
    assert.deepEqual(clock.sleeps, [1000, 2000, 4000]);
  });

  it("gives up after the retry budget", async () => {
    const wb = new FakeWb().always("GET", "/x", reply(503, { message: "down" }));
    await assert.rejects(client(wb, clock, 2).get("/x"), (error: unknown) => {
      assert.ok(error instanceof WbApiError);
      assert.equal(error.status, 503);
      assert.equal(error.message, "down");
      return true;
    });
    assert.equal(wb.requests.length, 3);
  });

  it("does not retry client errors", async () => {
    const wb = new FakeWb().always(
      "PUT",
      "/x",
      reply(400, { code: "IncorrectRequestBody", message: "Incorrect required body" }),
    );
    await assert.rejects(client(wb, clock).put("/x", {}), (error: unknown) => {
      assert.ok(error instanceof WbApiError);
      assert.equal(error.code, "IncorrectRequestBody");
      return true;
    });
    assert.equal(wb.requests.length, 1);
  });

  it("names errors without a code by status", async () => {
    const wb = new FakeWb().always(
      "GET",
      "/x",
      reply(401, { title: "unauthorized", detail: "token problem", code: "" }),
    );
    await assert.rejects(client(wb, clock).get("/x"), { code: "HTTP_401", message: "token problem" });
  });

  it("returns accepted non-2xx answers to the caller", async () => {
    const wb = new FakeWb().on("PUT", "/x", reply(409, [{ code: "X" }]));
    const result = await client(wb, clock).put("/x", {}, [409]);
    assert.deepEqual(result, { status: 409, body: [{ code: "X" }] });
  });

  it("retries network errors and then fails", async () => {
    const wb = new FakeWb().always("GET", "/x", () => new Error("ECONNRESET"));
    await assert.rejects(client(wb, clock, 1).get("/x"), { status: 0, message: "Network error: ECONNRESET" });
    assert.equal(wb.requests.length, 2);
    assert.deepEqual(clock.sleeps, [1000]);
  });

  it("survives a non-error rejection from fetch", async () => {
    const failing = new WbHttpClient({
      baseUrl: "https://wb.test",
      token: TOKEN,
      timeoutMs: 1000,
      limits: { maxRetries: 0, rateLimitMaxWaitMs: 0 },
      gate: new ApiGate("test", 0, clock),
      fetchFn: () => Promise.reject("boom"),
      clock,
    });
    await assert.rejects(failing.get("/x"), { message: "Network error: boom" });
  });

  it("uses the global fetch by default", async () => {
    const real = new WbHttpClient({
      baseUrl: "http://127.0.0.1:1",
      token: TOKEN,
      timeoutMs: 1000,
      limits: { maxRetries: 0, rateLimitMaxWaitMs: 0 },
      gate: new ApiGate("test", 0, clock),
    });
    await assert.rejects(real.get("/x"), { status: 0 });
  });

  it("keeps a non-JSON body as text", async () => {
    const wb = new FakeWb().on("GET", "/x", reply(200, "plain text"));
    assert.equal((await client(wb, clock).get("/x")).body, "plain text");
  });
});
