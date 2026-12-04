import assert from "node:assert/strict";
import { mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, describe, it } from "node:test";

import type { MemorySink } from "~/logger";
import { FileChangeWatcher, type FileStat, type StatListener, type StatWatch } from "~/services";

import { captureLogs } from ".";

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const stat = (mtimeMs: number, size: number): FileStat => ({ mtimeMs, size });

async function waitFor(condition: () => boolean): Promise<void> {
  for (const deadline = Date.now() + 5000; !condition() && Date.now() < deadline;) await wait(20);
}

class ManualStatWatch implements StatWatch {
  readonly watched: { path: string; intervalMs: number }[] = [];
  listener: StatListener | undefined;

  watch(path: string, intervalMs: number, listener: StatListener): void {
    this.watched.push({ path, intervalMs });
    this.listener = listener;
  }

  unwatch(_path: string, listener: StatListener): void {
    if (listener === this.listener) this.listener = undefined;
  }
}

describe("FileChangeWatcher", () => {
  let logs: MemorySink;
  const dir = mkdtempSync(join(tmpdir(), "wb-watch-"));
  after(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  beforeEach(() => {
    logs = captureLogs();
  });

  it("fires when the file appears, changes or disappears", () => {
    const stats = new ManualStatWatch();
    let changes = 0;
    const watcher = new FileChangeWatcher(
      "exchange/stocks.csv",
      () => {
        changes++;
      },
      250,
      stats,
    );
    watcher.start();
    watcher.start();
    assert.deepEqual(stats.watched, [{ path: "exchange/stocks.csv", intervalMs: 250 }]);
    stats.listener?.(stat(1000, 10), stat(0, 0));
    stats.listener?.(stat(1000, 10), stat(1000, 10));
    stats.listener?.(stat(1000, 12), stat(1000, 10));
    stats.listener?.(stat(0, 0), stat(1000, 12));
    assert.equal(changes, 3);
    assert.match(logs.lines.join(), /watcher.file_changed.*"missing":true/);
    watcher.stop();
    watcher.stop();
    assert.equal(stats.listener, undefined);
  });

  it("reacts to a real file write and removal", async () => {
    const path = join(dir, "stocks.csv");
    let changes = 0;
    const watcher = new FileChangeWatcher(
      path,
      () => {
        changes++;
      },
      20,
    );
    watcher.start();
    await wait(100);
    writeFileSync(path, "1;1");
    await waitFor(() => changes > 0);
    assert.equal(changes, 1);
    unlinkSync(path);
    await waitFor(() => changes > 1);
    watcher.stop();
    assert.equal(changes, 2);
  });
});
