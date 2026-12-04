import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import type { SyncReport } from "../src/domain/types.ts";
import { FsStockFileRepository } from "../src/repositories/stockFileRepository.ts";
import { FileSyncReportRepository } from "../src/repositories/syncReportRepository.ts";

const dir = mkdtempSync(join(tmpdir(), "wb-repo-"));
after(() => rmSync(dir, { recursive: true, force: true }));

describe("FsStockFileRepository", () => {
  it("returns content with the modification time", async () => {
    const path = join(dir, "stocks.csv");
    writeFileSync(path, "1;2");
    const modified = new Date("2026-12-05T09:00:00Z");
    utimesSync(path, modified, modified);
    const snapshot = await new FsStockFileRepository(path).read();
    assert.equal(snapshot?.content, "1;2");
    assert.equal(snapshot?.modifiedAt.getTime(), modified.getTime());
  });

  it("returns null for a missing file", async () => {
    assert.equal(await new FsStockFileRepository(join(dir, "missing.csv")).read(), null);
  });

  it("rethrows other errors", async () => {
    const folder = join(dir, "folder.csv");
    mkdirSync(folder);
    await assert.rejects(new FsStockFileRepository(folder).read());
  });
});

describe("FileSyncReportRepository", () => {
  const sample = (n: number) => ({ startedAt: String(n) }) as unknown as SyncReport;

  it("keeps the newest reports first up to the limit", async () => {
    const repository = new FileSyncReportRepository(join(dir, "data", "reports.json"), 2);
    assert.deepEqual(await repository.history(), []);
    await repository.save(sample(1));
    await repository.save(sample(2));
    await repository.save(sample(3));
    assert.deepEqual((await repository.history()).map((report) => report.startedAt), ["3", "2"]);
  });

  it("rethrows unreadable history", async () => {
    const path = join(dir, "broken.json");
    writeFileSync(path, "{");
    await assert.rejects(new FileSyncReportRepository(path).history(), SyntaxError);
  });
});
