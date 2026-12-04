import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";

import { ConfigError, loadConfig } from "~/config";
import { parseStockFile } from "~/stockFile";
import { ApiGate, WbHttpClient, WbMarketplaceApi } from "~/wb";

import { captureLogs, FakeClock, FakeWb, reply } from ".";

const base = {
  WB_TOKEN: "token",
  WB_CONTENT_API_URL: "https://content.example",
  WB_MARKETPLACE_API_URL: "https://marketplace.example",
  WB_COMMON_API_URL: "https://common.example",
  WB_WAREHOUSE_ID: "100002",
};

function http(wb: FakeWb) {
  const clock = new FakeClock();
  return new WbHttpClient({
    baseUrl: "https://wb.test",
    token: "t",
    timeoutMs: 1000,
    limits: { maxRetries: 0, rateLimitMaxWaitMs: 0 },
    gate: new ApiGate("test", 0, clock),
    fetchFn: wb.fetch,
    clock,
  });
}

describe("several warehouses", () => {
  beforeEach(() => void captureLogs());

  it("reads the warehouse map and marking settings", () => {
    const config = loadConfig({ ...base, WB_WAREHOUSES: "Основной=100002, Склад 2 = 100001" });
    assert.deepEqual(config.wb.warehouses, [
      { name: "Основной", id: 100002 },
      { name: "Склад 2", id: 100001 },
    ]);
    assert.equal(config.marking.ordersPollMs, 10_000);
    assert.deepEqual(loadConfig(base).wb.warehouses, []);
    assert.throws(() => loadConfig({ ...base, WB_WAREHOUSES: "Основной=x" }), ConfigError);
  });

  it("parses the warehouse column and keeps rows of different warehouses apart", () => {
    const parsed = parseStockFile(
      "баркод;склад;остаток\n1000001;Основной;5\n1000001;Склад 2;3\n1000002;7\n1;2;3;4\n",
      "reject",
    );
    assert.deepEqual(
      parsed.records.map((record) => [record.barcode, record.warehouse, record.amount]),
      [
        ["1000001", "Основной", 5],
        ["1000001", "Склад 2", 3],
        ["1000002", "", 7],
      ],
    );
    assert.deepEqual(
      parsed.issues.map((issue) => issue.reason),
      ["malformed_line"],
    );
  });

  it("lists new orders, reads their statuses and attaches codes", async () => {
    const wb = new FakeWb()
      .on(
        "GET",
        "/api/v3/orders/new",
        reply(200, {
          orders: [
            { id: 1, article: "A", skus: ["4600000000017"], warehouseId: 7, requiredMeta: ["sgtin"] },
            { id: 2, warehouseId: 7 },
          ],
        }),
      )
      .on("POST", "/api/v3/orders/status", reply(200, { orders: [{ id: 1, supplierStatus: "confirm" }, { id: 2 }] }))
      .on("PUT", "/api/v3/orders/1/meta/sgtin", reply(204));
    const api = new WbMarketplaceApi(http(wb));
    assert.deepEqual(await api.listNewOrders(), [
      { id: 1, article: "A", skus: ["4600000000017"], warehouseId: 7, requiredMeta: ["sgtin"] },
      { id: 2, article: "", skus: [], warehouseId: 7, requiredMeta: [] },
    ]);
    assert.deepEqual(
      [...(await api.orderStatuses([1, 2]))],
      [
        [1, "confirm"],
        [2, ""],
      ],
    );
    await api.attachSgtin(1, ["code"]);
    assert.deepEqual(wb.calls("PUT", "/api/v3/orders/1/meta/sgtin")[0]?.body, { sgtins: ["code"] });
    assert.deepEqual(wb.calls("POST", "/api/v3/orders/status")[0]?.body, { orders: [1, 2] });
  });
});
