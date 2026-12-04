import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { ConfigError, loadConfig } from "~/config";

const base = {
  WB_TOKEN: "token",
  WB_CONTENT_API_URL: "https://content.example/",
  WB_MARKETPLACE_API_URL: "https://marketplace.example",
  WB_COMMON_API_URL: "https://common.example",
  WB_WAREHOUSE_ID: "100002",
};

describe("loadConfig", () => {
  it("applies defaults and trims trailing slashes", () => {
    const config = loadConfig(base);
    assert.equal(config.wb.contentApiUrl, "https://content.example");
    assert.equal(config.wb.warehouseId, 100002);
    assert.equal(config.wb.batchSize, 1000);
    assert.equal(config.wb.contentIntervalMs, 600);
    assert.equal(config.wb.marketplaceIntervalMs, 1000);
    assert.equal(config.wb.commonIntervalMs, 1000);
    assert.equal(config.wb.rateLimitMaxWaitMs, 600_000);
    assert.equal(config.sync.catalogFullReloadMs, 86_400_000);
    assert.equal(config.sync.intervalMs, 60_000);
    assert.equal(config.sync.staleAfterMs, 3_600_000);
    assert.equal(config.sync.stalePolicy, "fallback");
    assert.equal(config.sync.fallbackAmount, 1);
    assert.equal(config.sync.concurrency, 20);
    assert.equal(config.sync.resendAttempts, 3);
    assert.equal(config.sync.resendDelayMs, 5000);
    assert.equal(config.sync.watchFile, true);
    assert.equal(config.sync.fullSyncIntervalMs, 600_000);
    assert.equal(config.sync.duplicatePolicy, "reject");
    assert.equal(config.sync.sharedSizePolicy, "sum");
    assert.equal(config.sync.stockFilePath, "./exchange/stocks.csv");
    assert.equal(config.statusPort, 8380);
    assert.equal(config.logLevel, "info");
    assert.equal(config.logRetentionDays, 7);
  });

  it("reads overrides", () => {
    const config = loadConfig({
      ...base,
      STALE_POLICY: "skip",
      FALLBACK_AMOUNT: "2",
      WATCH_FILE: "false",
      DUPLICATE_POLICY: "last",
      SHARED_SIZE_POLICY: "reject",
      WB_BATCH_SIZE: "500",
      STOCK_FILE_PATH: "/exchange/stocks.csv",
      LOG_LEVEL: "debug",
      LOG_RETENTION_DAYS: "0",
    });
    assert.equal(config.sync.stalePolicy, "skip");
    assert.equal(config.sync.fallbackAmount, 2);
    assert.equal(config.sync.watchFile, false);
    assert.equal(config.sync.duplicatePolicy, "last");
    assert.equal(config.sync.sharedSizePolicy, "reject");
    assert.equal(config.wb.batchSize, 500);
    assert.equal(config.sync.stockFilePath, "/exchange/stocks.csv");
    assert.equal(config.logLevel, "debug");
    assert.equal(config.logRetentionDays, 0);
  });

  it("collects every problem at once", () => {
    assert.throws(
      () =>
        loadConfig({
          WB_CONTENT_API_URL: "not a url",
          WB_MARKETPLACE_API_URL: " ",
          WB_COMMON_API_URL: "https://common.example",
          WB_WAREHOUSE_ID: "abc",
          WB_BATCH_SIZE: "5000",
          STALE_POLICY: "maybe",
        }),
      (error: unknown) => {
        assert.ok(error instanceof ConfigError);
        assert.deepEqual(error.problems, [
          "WB_TOKEN is required",
          "WB_CONTENT_API_URL must be a valid URL",
          "WB_MARKETPLACE_API_URL is required",
          "WB_WAREHOUSE_ID must be an integer from 1 to 9007199254740991",
          "WB_BATCH_SIZE must be an integer from 1 to 1000",
          "STALE_POLICY must be one of: skip, fallback",
        ]);
        return true;
      },
    );
  });

  it("keeps the fallback amount within the WB maximum", () => {
    assert.throws(
      () => loadConfig({ ...base, FALLBACK_AMOUNT: "100001" }),
      /FALLBACK_AMOUNT must be an integer from 0 to 100000/,
    );
  });

  it("requires the warehouse id", () => {
    assert.throws(() => loadConfig({ ...base, WB_WAREHOUSE_ID: undefined }), /WB_WAREHOUSE_ID is required/);
  });
});
