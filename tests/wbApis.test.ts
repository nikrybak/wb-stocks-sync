import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { IntervalRateLimiter } from "../src/wb/rateLimiter.ts";
import { WbCommonApi } from "../src/wb/wbCommonApi.ts";
import { WbContentApi } from "../src/wb/wbContentApi.ts";
import { WbHttpClient } from "../src/wb/wbHttpClient.ts";
import { WbMarketplaceApi } from "../src/wb/wbMarketplaceApi.ts";
import { captureLogs, card, FakeClock, FakeWb, reply } from "./support/fakes.ts";

function http(wb: FakeWb) {
  const clock = new FakeClock();
  return new WbHttpClient({
    baseUrl: "https://wb.test",
    token: "t",
    timeoutMs: 1000,
    maxRetries: 0,
    limiter: new IntervalRateLimiter(0, clock),
    fetchFn: wb.fetch,
    clock,
  });
}

describe("WbContentApi", () => {
  beforeEach(() => void captureLogs());

  it("walks the cursor until the last page and drops repeated cards", async () => {
    const firstPage = Array.from({ length: 100 }, (_, index) => card(index + 1, [[1000 + index, [`B${index}`]]]));
    const wb = new FakeWb().on(
      "POST",
      "/content/v2/get/cards/list",
      reply(200, { cards: firstPage, cursor: { updatedAt: "2026-12-01T00:00:00Z", nmID: 100, total: 100 } }),
      reply(200, { cards: [card(100, [[1099, ["B99"]]]), card(101, [[2000, ["C"]]])], cursor: { total: 2 } }),
    );
    const cards = await new WbContentApi(http(wb)).listAllCards();
    assert.equal(cards.length, 101);
    const calls = wb.calls("POST", "/content/v2/get/cards/list");
    assert.deepEqual(calls[0]?.body, { settings: { cursor: { limit: 100 }, filter: { withPhoto: -1 } } });
    assert.deepEqual(calls[1]?.body, {
      settings: { cursor: { limit: 100, updatedAt: "2026-12-01T00:00:00Z", nmID: 100 }, filter: { withPhoto: -1 } },
    });
  });

  it("stops when a full page has no cursor", async () => {
    const page = Array.from({ length: 100 }, (_, index) => card(index + 1, []));
    const wb = new FakeWb().always("POST", "/content/v2/get/cards/list", reply(200, { cards: page, cursor: { total: 100 } }));
    assert.equal((await new WbContentApi(http(wb)).listAllCards()).length, 100);
    assert.equal(wb.requests.length, 1);
  });
});

describe("WbMarketplaceApi", () => {
  beforeEach(() => void captureLogs());

  it("lists warehouses", async () => {
    const wb = new FakeWb().on("GET", "/api/v3/warehouses", reply(200, [{ id: 1, name: "Main" }]));
    assert.deepEqual(await new WbMarketplaceApi(http(wb)).listWarehouses(), [{ id: 1, name: "Main" }]);
  });

  it("puts stocks by chrtId into the warehouse", async () => {
    const wb = new FakeWb().on("PUT", "/api/v3/stocks/7", reply(204));
    const errors = await new WbMarketplaceApi(http(wb)).updateStocks(7, [{ chrtId: 1, amount: 2, barcodes: ["A"] }]);
    assert.deepEqual(errors, []);
    assert.deepEqual(wb.requests[0]?.body, { stocks: [{ chrtId: 1, amount: 2 }] });
  });

  it("returns per-item errors from 409", async () => {
    const wb = new FakeWb().on("PUT", "/api/v3/stocks/7", reply(409, [{ code: "NotFound", message: "m", data: [{ chrtId: 1 }] }]));
    const errors = await new WbMarketplaceApi(http(wb)).updateStocks(7, [{ chrtId: 1, amount: 2, barcodes: [] }]);
    assert.deepEqual(errors, [{ chrtId: 1, code: "NotFound", message: "m" }]);
  });

  it("treats a 409 without item details as a failed request", async () => {
    const wb = new FakeWb().on("PUT", "/api/v3/stocks/7", reply(409, { code: "WarehouseLocked", message: "locked" }));
    await assert.rejects(new WbMarketplaceApi(http(wb)).updateStocks(7, []), { status: 409, code: "WarehouseLocked" });
  });
});

describe("WbCommonApi", () => {
  beforeEach(() => void captureLogs());

  it("reads the seller info", async () => {
    const wb = new FakeWb().on("GET", "/api/v1/seller-info", reply(200, { name: "ИП", sid: "s" }));
    assert.deepEqual(await new WbCommonApi(http(wb)).sellerInfo(), { name: "ИП", sid: "s" });
  });
});
