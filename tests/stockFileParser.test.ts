import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { parseStockFile } from "~/stockFile";

describe("parseStockFile", () => {
  it("skips the header, BOM and blank lines", () => {
    const parsed = parseStockFile("﻿баркод;остаток\r\n2000000000001;5\r\n\r\n2000000000002; 0 \r\n", "reject");
    assert.equal(parsed.rows, 2);
    assert.deepEqual(parsed.records, [
      { barcode: "2000000000001", warehouse: "", amount: 5, line: 2 },
      { barcode: "2000000000002", warehouse: "", amount: 0, line: 4 },
    ]);
    assert.deepEqual(parsed.issues, []);
  });

  it("accepts a file without a header", () => {
    assert.equal(parseStockFile("2000000000001;5", "reject").records.length, 1);
  });

  it("reports invalid amounts instead of guessing", () => {
    const content = [
      "h;h",
      "2000000000001;",
      "2000000000002;-1",
      "2000000000003;н/д",
      "2000000000004;12,5",
      "2000000000005;7",
    ].join("\n");
    const parsed = parseStockFile(content, "reject");
    assert.deepEqual(
      parsed.issues.map((issue) => [issue.line, issue.reason]),
      [
        [2, "invalid_amount"],
        [3, "invalid_amount"],
        [4, "invalid_amount"],
        [5, "invalid_amount"],
      ],
    );
    assert.deepEqual(
      parsed.records.map((record) => record.barcode),
      ["2000000000005"],
    );
  });

  it("rejects amounts above the WB maximum", () => {
    const parsed = parseStockFile(["2000000000001;100000", "2000000000002;100001"].join("\n"), "reject");
    assert.deepEqual(
      parsed.records.map((record) => record.amount),
      [100000],
    );
    assert.deepEqual(
      parsed.issues.map((issue) => [issue.line, issue.reason]),
      [[2, "amount_too_large"]],
    );
  });

  it("reports malformed lines and barcodes", () => {
    const parsed = parseStockFile("h;h\n2000000000001;1;2;3\nABC;3\n2000000000002", "reject");
    assert.deepEqual(
      parsed.issues.map((issue) => issue.reason),
      ["malformed_line", "invalid_barcode", "malformed_line"],
    );
  });

  it("merges equal duplicates silently", () => {
    const parsed = parseStockFile("h;h\n2000000000001;5\n2000000000001;5", "reject");
    assert.deepEqual(parsed.records, [{ barcode: "2000000000001", warehouse: "", amount: 5, line: 3 }]);
    assert.deepEqual(parsed.issues, []);
  });

  it("rejects conflicting duplicates by default", () => {
    const parsed = parseStockFile("h;h\n2000000000001;145\n2000000000001;185\n2000000000002;1", "reject");
    assert.deepEqual(
      parsed.records.map((record) => record.barcode),
      ["2000000000002"],
    );
    assert.deepEqual(parsed.issues, [
      { line: 3, barcode: "2000000000001", raw: "2000000000001;185", reason: "duplicate_conflict" },
    ]);
  });

  it("can take the last value of a conflicting duplicate", () => {
    const parsed = parseStockFile("h;h\n2000000000001;145\n2000000000001;185", "last");
    assert.deepEqual(parsed.records, [{ barcode: "2000000000001", warehouse: "", amount: 185, line: 3 }]);
    assert.equal(parsed.issues.length, 1);
  });

  it("handles the real export sample", () => {
    const content = readFileSync(new URL("./fixtures/stocks.csv", import.meta.url), "utf8");
    const parsed = parseStockFile(content, "reject");
    assert.equal(parsed.rows, 3038);
    assert.equal(parsed.records.length, 3029);
    assert.deepEqual(
      parsed.issues.map((issue) => `${issue.raw}:${issue.reason}`),
      [
        "4623967982486;:invalid_amount",
        "4674547181936;-1:invalid_amount",
        "4613292361705;185:duplicate_conflict",
        "4678527204772;-3:invalid_amount",
        "4633168665581;н/д:invalid_amount",
        "4621782511273;12,5:invalid_amount",
      ],
    );
  });
});
