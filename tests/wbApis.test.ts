import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";

import { ApiGate, WbCommonApi, WbContentApi, WbHttpClient, WbMarketplaceApi } from "~/wb";

import { captureLogs, card, FakeClock, FakeWb, reply } from ".";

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

describe("WbContentApi", () => {
  beforeEach(() => void captureLogs());

  const LIST = "/content/v2/get/cards/list";
  const listBody = (cursor: object) => ({ settings: { sort: { ascending: true }, cursor, filter: { withPhoto: -1 } } });

  it("walks the change feed from the start and returns the last position", async () => {
    const firstPage = Array.from({ length: 100 }, (_, index) => card(index + 1, [[1000 + index, [`B${index}`]]]));
    const wb = new FakeWb().on(
      "POST",
      LIST,
      reply(200, { cards: firstPage, cursor: { updatedAt: "2026-12-01T00:00:00Z", nmID: 100, total: 100 } }),
      reply(200, {
        cards: [card(101, [[2000, ["C"]]])],
        cursor: { updatedAt: "2026-12-02T00:00:00Z", nmID: 101, total: 1 },
      }),
    );
    const changes = await new WbContentApi(http(wb)).listCardsChangedSince(null);
    assert.equal(changes.cards.length, 101);
    assert.deepEqual(changes.position, { updatedAt: "2026-12-02T00:00:00Z", nmID: 101 });
    const calls = wb.calls("POST", LIST);
    assert.deepEqual(calls[0]?.body, listBody({ limit: 100 }));
    assert.deepEqual(calls[1]?.body, listBody({ limit: 100, updatedAt: "2026-12-01T00:00:00Z", nmID: 100 }));
  });

  it("asks only for cards changed after the position and keeps it when nothing changed", async () => {
    const position = { updatedAt: "2026-12-04T16:31:37Z", nmID: 7 };
    const wb = new FakeWb().on("POST", LIST, reply(200, { cards: [], cursor: { ...position, total: 0 } }));
    const changes = await new WbContentApi(http(wb)).listCardsChangedSince(position);
    assert.deepEqual(changes, { cards: [], position });
    assert.deepEqual(wb.calls("POST", LIST)[0]?.body, listBody({ limit: 100, ...position }));
  });

  it("stops when a full page has no cursor", async () => {
    const page = Array.from({ length: 100 }, (_, index) => card(index + 1, []));
    const wb = new FakeWb().always("POST", LIST, reply(200, { cards: page, cursor: { total: 100 } }));
    const changes = await new WbContentApi(http(wb)).listCardsChangedSince(null);
    assert.deepEqual([changes.cards.length, changes.position], [100, null]);
    assert.equal(wb.requests.length, 1);
  });

  it("reads the trash", async () => {
    const wb = new FakeWb().on(
      "POST",
      "/content/v2/get/cards/trash",
      reply(200, { cards: [card(5, [])], cursor: { total: 1 } }),
    );
    assert.deepEqual(
      (await new WbContentApi(http(wb)).listTrashedCards()).map((item) => item.nmID),
      [5],
    );
    assert.deepEqual(wb.requests[0]?.body, { settings: { cursor: { limit: 100 } } });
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
    const errors = await new WbMarketplaceApi(http(wb)).updateStocks(7, [
      { warehouseId: 7, chrtId: 1, amount: 2, barcodes: ["A"] },
    ]);
    assert.deepEqual(errors, []);
    assert.deepEqual(wb.requests[0]?.body, { stocks: [{ chrtId: 1, amount: 2 }] });
  });

  it("reads stocks in chunks of 1000 chrtIds", async () => {
    const ids = Array.from({ length: 1001 }, (_, index) => index + 1);
    const wb = new FakeWb().on(
      "POST",
      "/api/v3/stocks/7",
      reply(200, { stocks: [{ chrtId: 1, amount: 3 }] }),
      reply(200, { stocks: [{ chrtId: 1001, amount: 0 }] }),
    );
    const amounts = await new WbMarketplaceApi(http(wb)).getStocks(7, ids);
    assert.deepEqual(
      [...amounts],
      [
        [1, 3],
        [1001, 0],
      ],
    );
    assert.deepEqual(
      wb.requests.map((request) => (request.body as { chrtIds: number[] }).chrtIds.length),
      [1000, 1],
    );
  });

  it("returns per-item errors from 409", async () => {
    const wb = new FakeWb().on(
      "PUT",
      "/api/v3/stocks/7",
      reply(409, [{ code: "NotFound", message: "m", data: [{ chrtId: 1 }] }]),
    );
    const errors = await new WbMarketplaceApi(http(wb)).updateStocks(7, [
      { warehouseId: 7, chrtId: 1, amount: 2, barcodes: [] },
    ]);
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
