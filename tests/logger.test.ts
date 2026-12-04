import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";

import { ConsoleSink, DailyFileSink, Logger, MemorySink, redact } from "~/logger";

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

  const files = (path: string) => readdirSync(path).sort();

  it("appends to a file per day", () => {
    let now = new Date("2026-12-05T23:59:00Z");
    const sink = new DailyFileSink(join(dir, "nested"), 7, () => now);
    sink.write("one");
    now = new Date("2026-12-06T00:01:00Z");
    sink.write("two");
    assert.equal(readFileSync(join(dir, "nested", "service-2026-12-05.log"), "utf8"), "one\n");
    assert.equal(readFileSync(join(dir, "nested", "service-2026-12-06.log"), "utf8"), "two\n");
  });

  it("uses the current date by default", () => {
    const path = join(dir, "today");
    new DailyFileSink(path, 7).write("now");
    const day = new Date().toISOString().slice(0, 10);
    assert.equal(readFileSync(join(path, `service-${day}.log`), "utf8"), "now\n");
  });

  it("keeps the last days of logs and removes older ones when the day changes", () => {
    const path = join(dir, "retention");
    mkdirSync(path);
    for (const name of [
      "service-2026-11-30.log",
      "service-2026-12-01.log",
      "service-2026-12-02.log",
      "notes.txt",
      "service-old.log",
    ]) {
      writeFileSync(join(path, name), "x");
    }
    let now = new Date("2026-12-03T12:00:00Z");
    const sink = new DailyFileSink(path, 3, () => now);
    sink.write("first");
    assert.deepEqual(files(path), [
      "notes.txt",
      "service-2026-12-01.log",
      "service-2026-12-02.log",
      "service-2026-12-03.log",
      "service-old.log",
    ]);
    writeFileSync(join(path, "service-2026-11-01.log"), "x");
    sink.write("same day");
    assert.ok(files(path).includes("service-2026-11-01.log"));
    now = new Date("2026-12-04T00:00:01Z");
    sink.write("next day");
    assert.deepEqual(files(path), [
      "notes.txt",
      "service-2026-12-02.log",
      "service-2026-12-03.log",
      "service-2026-12-04.log",
      "service-old.log",
    ]);
  });

  it("keeps every file when retention is 0", () => {
    const path = join(dir, "forever");
    mkdirSync(path);
    writeFileSync(join(path, "service-2020-01-01.log"), "x");
    new DailyFileSink(path, 0, () => new Date("2026-12-05T10:00:00Z")).write("line");
    assert.deepEqual(files(path), ["service-2020-01-01.log", "service-2026-12-05.log"]);
  });

  it("reports an old log it cannot remove and keeps writing", () => {
    const path = join(dir, "locked");
    mkdirSync(join(path, "service-2020-01-01.log"), { recursive: true });
    const original = process.stderr.write.bind(process.stderr);
    const written: string[] = [];
    process.stderr.write = ((chunk: string) => written.push(chunk) > 0) as typeof process.stderr.write;
    try {
      new DailyFileSink(path, 1, () => new Date("2026-12-05T10:00:00Z")).write("line");
    } finally {
      process.stderr.write = original;
    }
    assert.match(written.join(), /Cannot remove old log service-2020-01-01\.log/);
    assert.equal(readFileSync(join(path, "service-2026-12-05.log"), "utf8"), "line\n");
  });
});
