import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";

import type { SyncConfig } from "~/config";
import type { StockUpdate } from "~/domain";
import { CatalogService, StockSyncService, type StockSyncOptions, type StockWriter } from "~/services";
import { WbApiError, type StockItemError } from "~/wb";

import { captureLogs, card, FakeClock, MemoryReports, MemoryStockFiles } from ".";

const NOW = Date.parse("2026-12-05T10:00:00Z");
const MINUTE = 60_000;

const sync: SyncConfig = {
  stockFilePath: "memory://stocks.csv",
  intervalMs: MINUTE,
  staleAfterMs: 60 * MINUTE,
  stalePolicy: "skip",
  fallbackAmount: 1,
  duplicatePolicy: "reject",
  sharedSizePolicy: "sum",
  catalogFullReloadMs: 30 * MINUTE,
  concurrency: 20,
  resendAttempts: 0,
  resendDelayMs: 5000,
  watchFile: false,
  fullSyncIntervalMs: 10 * MINUTE,
};

const cards = [
  card(1, [
    [10, ["1000001"]],
    [11, ["1000002"]],
  ]),
  card(2, [
    [20, ["1000003"]],
    [21, ["1000004", "1000005"]],
  ]),
];

type Answer = StockItemError[] | Error;

class RecordingWriter implements StockWriter {
  readonly calls: Array<{ warehouseId: number; updates: StockUpdate[] }> = [];
  readonly #answers: Answer[];

  constructor(...answers: Answer[]) {
    this.#answers = answers;
  }

  async updateStocks(warehouseId: number, updates: readonly StockUpdate[]): Promise<StockItemError[]> {
    this.calls.push({ warehouseId, updates: [...updates] });
    const answer = this.#answers.shift() ?? [];
    if (answer instanceof Error) throw answer;
    return answer;
  }
}

function setup(
  content: string | null,
  options: Partial<StockSyncOptions> = {},
  writer = new RecordingWriter(),
  ageMs = MINUTE,
) {
  const clock = new FakeClock(NOW);
  const files = new MemoryStockFiles(content === null ? null : { content, modifiedAt: new Date(NOW - ageMs) });
  const reports = new MemoryReports();
  const listCardsChangedSince =
    options.stockFilePath === "broken"
      ? () => Promise.reject(new Error("content api down"))
      : async () => ({ cards, position: null });
  const service = new StockSyncService(
    {
      files,
      catalog: new CatalogService({ listCardsChangedSince, listTrashedCards: async () => [] }, MINUTE, clock),
      writer,
      reports,
      clock,
    },
    { ...sync, warehouseId: 100002, batchSize: 1000, ...options },
  );
  return { service, writer, reports, clock, files };
}

const FILE = "баркод;остаток\n1000001;5\n1000002;0\n1000003;7\n1000004;1\n1000005;2\n1000009;9\n1000006;-1\n";

describe("StockSyncService", () => {
  beforeEach(() => void captureLogs());

  it("sends every known barcode as an absolute amount by chrtId", async () => {
    const { service, writer, reports } = setup(FILE);
    const report = await service.run();
    assert.equal(writer.calls.length, 1);
    assert.equal(writer.calls[0]?.warehouseId, 100002);
    assert.deepEqual(
      writer.calls[0]?.updates.map(({ chrtId, amount }) => [chrtId, amount]),
      [
        [10, 5],
        [11, 0],
        [20, 7],
        [21, 3],
      ],
    );
    assert.equal(report.status, "partial");
    assert.equal(report.mode, "file");
    assert.equal(report.rows, 7);
    assert.equal(report.sent, 4);
    assert.equal(report.updated, 4);
    assert.deepEqual(
      report.issues.map((issue) => `${issue.raw}:${issue.reason}`),
      ["1000009;9:unknown_barcode", "1000006;-1:invalid_amount"],
    );
    assert.equal(report.source.stale, false);
    assert.equal(report.startedAt, "2026-12-05T10:00:00.000Z");
    assert.deepEqual(reports.reports, [report]);
  });

  it("is ok when the file is clean", async () => {
    const { service } = setup("1000001;5\n1000003;1");
    assert.equal((await service.run()).status, "ok");
  });

  it("splits large uploads into batches", async () => {
    const { service, writer } = setup("1000001;1\n1000002;2\n1000003;3", { batchSize: 2 });
    const report = await service.run();
    assert.deepEqual(
      writer.calls.map((call) => call.updates.length),
      [2, 1],
    );
    assert.equal(report.updated, 3);
  });

  it("resends the rest of a batch without the rejected items", async () => {
    const writer = new RecordingWriter([{ chrtId: 11, code: "NotFound", message: "size not found" }], []);
    const { service } = setup("1000001;1\n1000002;2\n1000003;3", {}, writer);
    const report = await service.run();
    assert.deepEqual(
      writer.calls.map((call) => call.updates.map((update) => update.chrtId)),
      [
        [10, 11, 20],
        [10, 20],
      ],
    );
    assert.equal(report.updated, 2);
    assert.deepEqual(report.failed, [
      { chrtId: 11, amount: 2, barcodes: ["1000002"], code: "NotFound", message: "size not found" },
    ]);
    assert.equal(report.status, "partial");
  });

  it("stops resending after the second rejection", async () => {
    const writer = new RecordingWriter(
      [{ chrtId: 10, code: "E1", message: "" }],
      [{ chrtId: 20, code: "E2", message: "" }],
      [],
    );
    const { service } = setup("1000001;1\n1000003;3", {}, writer);
    const report = await service.run();
    assert.equal(writer.calls.length, 2);
    assert.deepEqual(
      report.failed.map((item) => item.code),
      ["E1", "E2"],
    );
    assert.equal(report.status, "failed");
  });

  it("marks the whole batch failed when the request fails", async () => {
    const writer = new RecordingWriter(new WbApiError(503, { message: "down" }), []);
    const { service } = setup("1000001;1\n1000002;2\n1000003;3", { batchSize: 2 }, writer);
    const report = await service.run();
    assert.deepEqual(
      report.failed.map((item) => [item.chrtId, item.code]),
      [
        [10, "HTTP_503"],
        [11, "HTTP_503"],
      ],
    );
    assert.equal(report.updated, 1);
    assert.equal(report.status, "partial");
  });

  it("names unexpected writer errors", async () => {
    const writer = new RecordingWriter(new TypeError("bad"));
    const { service } = setup("1000001;1", {}, writer);
    const report = await service.run();
    assert.deepEqual(
      report.failed.map((item) => [item.code, item.message]),
      [["UnexpectedError", "bad"]],
    );
    assert.equal(report.status, "failed");
  });

  it("skips sending when the file is missing", async () => {
    const { service, writer } = setup(null);
    const report = await service.run();
    assert.equal(writer.calls.length, 0);
    assert.equal(report.status, "skipped");
    assert.equal(report.source.missing, true);
    assert.equal(report.error, "Stock file not found");
  });

  it("skips sending when the file is stale", async () => {
    const { service, writer } = setup(FILE, {}, new RecordingWriter(), 61 * MINUTE);
    const report = await service.run();
    assert.equal(writer.calls.length, 0);
    assert.equal(report.status, "skipped");
    assert.equal(report.source.stale, true);
    assert.match(report.error ?? "", /older than 3600000 ms/);
  });

  it("sets the fallback amount for every size when configured", async () => {
    const { service, writer } = setup(null, { stalePolicy: "fallback" });
    const report = await service.run();
    assert.deepEqual(
      writer.calls[0]?.updates.map(({ chrtId, amount }) => [chrtId, amount]),
      [
        [10, 1],
        [11, 1],
        [20, 1],
        [21, 1],
      ],
    );
    assert.equal(report.mode, "fallback");
    assert.equal(report.status, "partial");
    assert.equal(report.error, "Stock file not found");
  });

  it("resends the whole file after an error until it goes through", async () => {
    const writer = new RecordingWriter(new WbApiError(503, null), new WbApiError(503, null), []);
    const { service } = setup("1000001;1\n1000003;3", { resendAttempts: 3 }, writer);
    const report = await service.run();
    assert.deepEqual(
      writer.calls.map((call) => call.updates.map((update) => update.chrtId)),
      [
        [10, 20],
        [10, 20],
        [10, 20],
      ],
    );
    assert.equal(report.attempts, 3);
    assert.equal(report.status, "ok");
    assert.deepEqual(report.failed, []);
  });

  it("stops resending after the configured attempts", async () => {
    const writer = new RecordingWriter(new WbApiError(503, null), new WbApiError(503, null), new WbApiError(503, null));
    const { service } = setup("1000001;1", { resendAttempts: 1 }, writer);
    const report = await service.run();
    assert.equal(writer.calls.length, 2);
    assert.equal(report.attempts, 2);
    assert.equal(report.status, "failed");
  });

  it("sends batches in parallel up to the thread limit", async () => {
    let inFlight = 0;
    let peak = 0;
    const writer: StockWriter = {
      updateStocks: async () => {
        inFlight++;
        peak = Math.max(peak, inFlight);
        await new Promise((resolve) => setImmediate(resolve));
        inFlight--;
        return [];
      },
    };
    const file = ["1000001;1", "1000002;2", "1000003;3", "1000004;4"].join("\n");
    const { service } = setup(file, { batchSize: 1, concurrency: 3 }, writer as RecordingWriter);
    const report = await service.run();
    assert.equal(peak, 3);
    assert.equal(report.updated, 4);
  });

  it("sends only sizes whose amount changed since the last pass", async () => {
    const { service, writer, clock, files } = setup("1000001;1\n1000003;3");
    const first = await service.run();
    assert.equal(first.fullSync, true);
    files.snapshot = { content: "1000001;1\n1000003;4", modifiedAt: new Date(NOW) };
    clock.current += MINUTE;
    const second = await service.run();
    clock.current += MINUTE;
    const third = await service.run();
    assert.deepEqual(
      writer.calls.map((call) => call.updates.map(({ chrtId, amount }) => [chrtId, amount])),
      [
        [
          [10, 1],
          [20, 3],
        ],
        [[20, 4]],
      ],
    );
    assert.deepEqual(
      [second.sent, second.unchanged, second.updated, second.fullSync, second.status],
      [1, 1, 1, false, "ok"],
    );
    assert.deepEqual([third.sent, third.unchanged, third.updated, third.status], [0, 2, 0, "ok"]);
  });

  it("sends the whole file again once the full sync interval passes", async () => {
    const { service, writer, clock } = setup("1000001;1\n1000003;3");
    await service.run();
    clock.current += 10 * MINUTE;
    const report = await service.run();
    assert.equal(writer.calls.length, 2);
    assert.equal(report.fullSync, true);
    assert.equal(report.sent, 2);
  });

  it("sends items WB rejected again on the next pass", async () => {
    const writer = new RecordingWriter([{ chrtId: 20, code: "E", message: "" }]);
    const { service, clock } = setup("1000001;1\n1000003;3", {}, writer);
    await service.run();
    clock.current += MINUTE;
    await service.run();
    assert.deepEqual(
      writer.calls.map((call) => call.updates.map((update) => update.chrtId)),
      [[10, 20], [10], [20]],
    );
  });

  it("resends the whole file when the changed part fails", async () => {
    const writer = new RecordingWriter([], new WbApiError(503, null), []);
    const { service, clock, files } = setup("1000001;1\n1000003;3", { resendAttempts: 1 }, writer);
    await service.run();
    files.snapshot = { content: "1000001;1\n1000003;4", modifiedAt: new Date(NOW) };
    clock.current += MINUTE;
    const report = await service.run();
    assert.deepEqual(
      writer.calls.map((call) => call.updates.map((update) => update.chrtId)),
      [[10, 20], [20], [10, 20]],
    );
    assert.deepEqual(
      [report.sent, report.unchanged, report.updated, report.attempts, report.fullSync],
      [2, 0, 2, 2, true],
    );
  });

  it("plans without sending in dry run", async () => {
    const { service, writer } = setup(FILE, { dryRun: true });
    const report = await service.run();
    assert.equal(writer.calls.length, 0);
    assert.equal(report.dryRun, true);
    assert.equal(report.status, "skipped");
    assert.equal(report.sent, 4);
    assert.equal(report.updated, 0);
  });

  it("reports a crash instead of throwing", async () => {
    const { service, reports } = setup(FILE, { stockFilePath: "broken" });
    const report = await service.run();
    assert.equal(report.status, "failed");
    assert.equal(report.error, "content api down");
    assert.equal(reports.reports.length, 1);
  });

  it("reports non-error crashes", async () => {
    const clock = new FakeClock(NOW);
    const service = new StockSyncService(
      {
        files: { path: "x", read: () => Promise.reject("disk") },
        catalog: new CatalogService(
          { listCardsChangedSince: async () => ({ cards: [], position: null }), listTrashedCards: async () => [] },
          0,
          clock,
        ),
        writer: new RecordingWriter(),
        reports: new MemoryReports(),
        clock,
      },
      { ...sync, warehouseId: 1, batchSize: 1000 },
    );
    const report = await service.run();
    assert.equal(report.error, "disk");
    assert.equal(report.source.missing, true);
  });
});
