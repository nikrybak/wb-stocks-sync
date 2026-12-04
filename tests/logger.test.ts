import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { ConsoleSink, DailyFileSink, Logger, MemorySink, redact } from "../src/logger/logger.ts";

describe("redact", () => {
  it("masks secrets at any depth and keeps the rest", () => {
    assert.deepEqual(
      redact({ headers: { Authorization: "t", Accept: "json" }, list: [{ token: "x", ok: 1 }], value: null }),
      { headers: { Authorization: "***", Accept: "json" }, list: [{ token: "***", ok: 1 }], value: null },
    );
  });
});

describe("Logger", () => {
  it("writes JSON lines at or above the threshold", () => {
    const sink = new MemorySink();
    const log = Logger.configure([sink], "info", () => new Date("2026-12-05T10:00:00Z"));
    log.debug("hidden");
    log.info("shown", { a: 1 });
    log.warn("warned");
    log.error("failed", { Authorization: "secret" });
    assert.deepEqual(sink.entries(), [
      { time: "2026-12-05T10:00:00.000Z", level: "info", message: "shown", a: 1 },
      { time: "2026-12-05T10:00:00.000Z", level: "warn", message: "warned" },
      { time: "2026-12-05T10:00:00.000Z", level: "error", message: "failed", Authorization: "***" },
    ]);
  });

  it("is a singleton that can be reconfigured", () => {
    const sink = new MemorySink();
    const log = Logger.configure([sink], "debug");
    assert.equal(Logger.get(), log);
    Logger.get().debug("x");
    assert.equal(sink.lines.length, 1);
  });

  it("console sink writes one line to stdout", () => {
    const original = process.stdout.write.bind(process.stdout);
    const written: string[] = [];
    process.stdout.write = ((chunk: string) => written.push(chunk) > 0) as typeof process.stdout.write;
    try {
      new ConsoleSink().write("raw");
    } finally {
      process.stdout.write = original;
    }
    assert.deepEqual(written, ["raw\n"]);
  });
});

describe("DailyFileSink", () => {
  const dir = mkdtempSync(join(tmpdir(), "wb-logs-"));
  after(() => rmSync(dir, { recursive: true, force: true }));

  it("appends to a file per day", () => {
    let now = new Date("2026-12-05T23:59:00Z");
    const sink = new DailyFileSink(join(dir, "nested"), () => now);
    sink.write("one");
    now = new Date("2026-12-06T00:01:00Z");
    sink.write("two");
    assert.equal(readFileSync(join(dir, "nested", "service-2026-12-05.log"), "utf8"), "one\n");
    assert.equal(readFileSync(join(dir, "nested", "service-2026-12-06.log"), "utf8"), "two\n");
  });

  it("uses the current date by default", () => {
    new DailyFileSink(dir).write("now");
    const day = new Date().toISOString().slice(0, 10);
    assert.equal(readFileSync(join(dir, `service-${day}.log`), "utf8"), "now\n");
  });
});
