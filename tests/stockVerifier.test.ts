import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";

import type { StockUpdate } from "~/domain";
import { StockVerifier, type StockPlanner, type StockReader, type SyncPlan } from "~/services";

import { captureLogs } from ".";

function planner(updates: StockUpdate[]): StockPlanner {
  const plan: SyncPlan = { mode: "file", rows: updates.length, updates, issues: [], skipReason: null };
  return { plan: () => Promise.resolve(plan) };
}

class MapReader implements StockReader {
  readonly asked: { warehouseId: number; chrtIds: number[] }[] = [];
  readonly #amounts: Map<number, number>;

  constructor(amounts: [number, number][]) {
    this.#amounts = new Map(amounts);
  }

  getStocks(warehouseId: number, chrtIds: readonly number[]): Promise<ReadonlyMap<number, number>> {
    this.asked.push({ warehouseId, chrtIds: [...chrtIds] });
    return Promise.resolve(this.#amounts);
  }
}

describe("StockVerifier", () => {
  let logs: ReturnType<typeof captureLogs>;
  beforeEach(() => {
    logs = captureLogs();
  });

  it("confirms every planned size matches WB", async () => {
    const reader = new MapReader([
      [10, 5],
      [11, 0],
    ]);
    const updates = [
      { warehouseId: 7, chrtId: 10, amount: 5, barcodes: ["A"] },
      { warehouseId: 7, chrtId: 11, amount: 0, barcodes: ["B"] },
    ];
    const report = await new StockVerifier(planner(updates), reader).run();
    assert.deepEqual(report, { mode: "file", checked: 2, matched: 2, mismatches: [] });
    assert.deepEqual(reader.asked, [{ warehouseId: 7, chrtIds: [10, 11] }]);
    assert.equal(logs.entries().at(-1)?.level, "info");
  });

  it("reports sizes whose WB amount differs or is missing", async () => {
    const reader = new MapReader([[10, 4]]);
    const updates = [
      { warehouseId: 7, chrtId: 10, amount: 5, barcodes: ["A"] },
      { warehouseId: 7, chrtId: 12, amount: 3, barcodes: ["C"] },
    ];
    const report = await new StockVerifier(planner(updates), reader).run();
    assert.deepEqual(report.mismatches, [
      { warehouseId: 7, chrtId: 10, barcodes: ["A"], expected: 5, actual: 4 },
      { warehouseId: 7, chrtId: 12, barcodes: ["C"], expected: 3, actual: 0 },
    ]);
    assert.equal(report.matched, 0);
    assert.deepEqual([logs.entries().at(-1)?.level, logs.entries().at(-1)?.mismatched], ["error", 2]);
  });
});
