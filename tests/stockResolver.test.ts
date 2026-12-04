import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { fallbackUpdates, resolveUpdates } from "~/domain";
import { Catalog } from "~/services";

const catalog = new Catalog([
  { chrtId: 1, barcodes: ["A1"] },
  { chrtId: 2, barcodes: ["B1", "B2"] },
  { chrtId: 3, barcodes: ["C1"] },
]);

const records = [
  { barcode: "A1", warehouse: "", amount: 5, line: 2 },
  { barcode: "B1", warehouse: "", amount: 3, line: 3 },
  { barcode: "X9", warehouse: "", amount: 1, line: 4 },
  { barcode: "B2", warehouse: "", amount: 4, line: 5 },
];

describe("resolveUpdates", () => {
  it("maps barcodes to chrtId and sums sizes sharing one chrtId", () => {
    const { updates, issues } = resolveUpdates(records, catalog, "sum", 7);
    assert.deepEqual(updates, [
      { warehouseId: 7, chrtId: 1, amount: 5, barcodes: ["A1"] },
      { warehouseId: 7, chrtId: 2, amount: 7, barcodes: ["B1", "B2"] },
    ]);
    assert.deepEqual(issues, [{ line: 4, barcode: "X9", raw: "X9;1", reason: "unknown_barcode" }]);
  });

  it("rejects a summed size above the WB maximum", () => {
    const big = [
      { barcode: "B1", warehouse: "", amount: 60_000, line: 2 },
      { barcode: "B2", warehouse: "", amount: 40_001, line: 3 },
    ];
    const { updates, issues } = resolveUpdates(big, catalog, "sum", 7);
    assert.deepEqual(updates, []);
    assert.deepEqual(
      issues.map((issue) => [issue.line, issue.reason]),
      [
        [2, "amount_too_large"],
        [3, "amount_too_large"],
      ],
    );
  });

  it("rejects sizes with several barcodes when asked", () => {
    const { updates, issues } = resolveUpdates(records, catalog, "reject", 7);
    assert.deepEqual(updates, [{ warehouseId: 7, chrtId: 1, amount: 5, barcodes: ["A1"] }]);
    assert.deepEqual(
      issues.map((issue) => [issue.line, issue.reason]),
      [
        [3, "barcode_conflict"],
        [4, "unknown_barcode"],
        [5, "barcode_conflict"],
      ],
    );
  });

  it("does not touch sizes missing from the file", () => {
    const { updates } = resolveUpdates([{ barcode: "A1", warehouse: "", amount: 1, line: 2 }], catalog, "sum", 7);
    assert.deepEqual(
      updates.map((update) => update.chrtId),
      [1],
    );
  });
});

describe("fallbackUpdates", () => {
  it("sets the same amount for every size", () => {
    assert.deepEqual(fallbackUpdates(catalog, 1, 7), [
      { warehouseId: 7, chrtId: 1, amount: 1, barcodes: ["A1"] },
      { warehouseId: 7, chrtId: 2, amount: 1, barcodes: ["B1", "B2"] },
      { warehouseId: 7, chrtId: 3, amount: 1, barcodes: ["C1"] },
    ]);
  });

  it("returns no barcodes for an unknown size", () => {
    assert.deepEqual(catalog.barcodesOf(42), []);
    assert.equal(catalog.size, 3);
  });
});
