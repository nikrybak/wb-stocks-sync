import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, describe, it } from "node:test";

import { App } from "~/app";
import { loadConfig } from "~/config";

import { captureLogs, card, FakeClock, FakeWb, reply } from ".";

const dir = mkdtempSync(join(tmpdir(), "wb-app-"));
after(() => {
  rmSync(dir, { recursive: true, force: true });
});

function config(stockFilePath: string) {
  return loadConfig({
    WB_TOKEN: "token",
    WB_CONTENT_API_URL: "https://content.test",
    WB_MARKETPLACE_API_URL: "https://marketplace.test",
    WB_COMMON_API_URL: "https://common.test",
    WB_WAREHOUSE_ID: "100002",
    STOCK_FILE_PATH: stockFilePath,
    DATA_DIR: join(dir, "data"),
    LOG_DIR: join(dir, "logs"),
  });
}

async function waitFor(condition: () => boolean): Promise<void> {
  for (const deadline = Date.now() + 5000; !condition() && Date.now() < deadline;) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

function wb() {
  return new FakeWb()
    .on("GET", "/api/v1/seller-info", reply(200, { name: "ИП Тестовый", sid: "s" }))
    .on(
      "GET",
      "/api/v3/warehouses",
      reply(200, [
        { id: 100001, name: "Склад 2" },
        { id: 100002, name: "Основной склад" },
      ]),
    )
    .on(
      "POST",
      "/content/v2/get/cards/list",
      reply(200, { cards: [card(1, [[10, ["2000000000017"]]])], cursor: { total: 1 } }),
    )
    .on("PUT", "/api/v3/stocks/100002", reply(204))
    .on("POST", "/api/v3/stocks/100002", reply(200, { stocks: [{ chrtId: 10, amount: 12 }] }));
}

describe("App", () => {
  beforeEach(() => void captureLogs());

  it("checks the token and the warehouse, then runs one pass end to end", async () => {
    const file = join(dir, "stocks.csv");
    writeFileSync(file, "баркод;остаток\r\n2000000000017;12\r\n");
    const fake = wb();
    const app = new App(config(file), { fetchFn: fake.fetch, clock: new FakeClock(Date.now()) });
    await app.preflight();
    const report = await app.sync.run();
    assert.equal(report.status, "ok");
    assert.equal(report.updated, 1);
    assert.deepEqual(fake.calls("PUT", "/api/v3/stocks/100002")[0]?.body, { stocks: [{ chrtId: 10, amount: 12 }] });
    const noChanges = reply(200, { cards: [], cursor: { total: 0 } });
    fake.on("POST", "/content/v2/get/cards/list", noChanges).on("POST", "/content/v2/get/cards/trash", noChanges);
    const verified = await app.verifier.run();
    assert.deepEqual([verified.checked, verified.matched, verified.mismatches], [1, 1, []]);
    assert.deepEqual(fake.calls("POST", "/api/v3/stocks/100002")[0]?.body, { chrtIds: [10] });
    const saved = JSON.parse(readFileSync(join(dir, "data", "reports.json"), "utf8")) as unknown[];
    assert.equal(saved.length, 1);
    assert.deepEqual(
      app.limits().map((gate) => [gate.name, gate.intervalMs, gate.requests]),
      [
        ["content", 600, 3],
        ["marketplace", 1000, 3],
        ["common", 1000, 1],
      ],
    );
  });

  it("fails preflight with the list of warehouses when the id is wrong", async () => {
    const app = new App(
      { ...config("x"), wb: { ...config("x").wb, warehouseId: 1 } },
      { fetchFn: wb().fetch, clock: new FakeClock() },
    );
    await assert.rejects(
      app.preflight(),
      /Warehouse 1 not found\. Available: 100001 \(Склад 2\), 100002 \(Основной склад\)/,
    );
  });

  it("starts the schedule and the file watcher and stops cleanly", async () => {
    const file = join(dir, "watched.csv");
    writeFileSync(file, "2000000000017;1");
    const fake = wb()
      .always("POST", "/content/v2/get/cards/list", reply(200, { cards: [], cursor: { total: 0 } }))
      .always("POST", "/content/v2/get/cards/trash", reply(200, { cards: [], cursor: { total: 0 } }))
      .always("PUT", "/api/v3/stocks/100002", reply(204));
    const puts = () => fake.calls("PUT", "/api/v3/stocks/100002");
    const app = new App(config(file), { fetchFn: fake.fetch, clock: new FakeClock(Date.now()) });
    await app.status.listen(0, "127.0.0.1");
    app.start();
    await waitFor(() => puts().length === 1);
    writeFileSync(file, "2000000000017;5");
    await waitFor(() => puts().length === 2);
    await app.stop();
    assert.deepEqual(
      puts().map((call) => call.body),
      [{ stocks: [{ chrtId: 10, amount: 1 }] }, { stocks: [{ chrtId: 10, amount: 5 }] }],
    );
  });

  it("does not watch the file when disabled", async () => {
    const base = config("x");
    const app = new App(
      { ...base, sync: { ...base.sync, watchFile: false } },
      { fetchFn: wb().fetch, clock: new FakeClock() },
    );
    app.start();
    await app.stop();
  });
});
