import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { toCatalogSizes, toStockAmounts, toStockItemErrors, toUpdateStocksRequest } from "~/wb";

describe("mappers", () => {
  it("flattens card sizes into catalog sizes", () => {
    const sizes = toCatalogSizes([{ nmID: 1, sizes: [{ chrtID: 10, skus: ["A"] }, { chrtID: 11 }] }, { nmID: 2 }]);
    assert.deepEqual(sizes, [
      { chrtId: 10, barcodes: ["A"] },
      { chrtId: 11, barcodes: [] },
    ]);
  });

  it("builds the stocks request with chrtId and amount only", () => {
    assert.deepEqual(toUpdateStocksRequest([{ warehouseId: 7, chrtId: 10, amount: 3, barcodes: ["A"] }]), {
      stocks: [{ chrtId: 10, amount: 3 }],
    });
  });

  it("reads stock amounts by chrtId", () => {
    assert.deepEqual(
      [
        ...toStockAmounts({
          stocks: [
            { chrtId: 1, amount: 0 },
            { chrtId: 2, amount: 7 },
          ],
        }),
      ],
      [
        [1, 0],
        [2, 7],
      ],
    );
    assert.equal(toStockAmounts({}).size, 0);
  });

  it("reads per-item errors from an array body", () => {
    const errors = toStockItemErrors([
      {
        code: "NotFound",
        message: "no such size",
        data: [{ chrtId: 10, amount: 3 }, { chrtId: "bad" }],
      },
      { code: "Other", data: { chrtId: 11 } },
    ]);
    assert.deepEqual(errors, [
      { chrtId: 10, code: "NotFound", message: "no such size" },
      { chrtId: 11, code: "Other", message: "" },
    ]);
  });

  it("reads a single error object and ignores unknown shapes", () => {
    assert.deepEqual(toStockItemErrors({ data: [{ chrtId: 5 }] }), [{ chrtId: 5, code: "UnknownError", message: "" }]);
    assert.deepEqual(toStockItemErrors("oops"), []);
    assert.deepEqual(toStockItemErrors([{ code: "X", data: [1, null] }]), []);
  });
});
