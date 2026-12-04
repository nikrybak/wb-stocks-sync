import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import type { SyncReport } from "../src/domain/types.ts";
import { escapeHtml, renderStatusPage } from "../src/http/statusPage.ts";
import { StatusServer } from "../src/http/statusServer.ts";
import { captureLogs, MemoryReports } from "./support/fakes.ts";

const report: SyncReport = {
  startedAt: "2026-12-05T10:00:00.000Z",
  finishedAt: "2026-12-05T10:00:03.000Z",
  status: "partial",
  mode: "file",
  dryRun: false,
  warehouseId: 100002,
  source: { path: "./exchange/stocks.csv", modifiedAt: "2026-12-05T09:59:00.000Z", ageMs: 60_000, missing: false, stale: false },
  rows: 3038,
  sent: 2900,
  unchanged: 0,
  fullSync: true,
  updated: 2899,
  attempts: 1,
  failed: [{ chrtId: 7, amount: 3, barcodes: ["111", "222"], code: "NotFound", message: "<b>bad</b>" }],
  issues: [{ line: 199, barcode: "4623967982486", raw: "4623967982486;", reason: "invalid_amount" }],
  error: null,
};

describe("renderStatusPage", () => {
  it("shows the last run, failures, file problems and history", () => {
    const html = renderStatusPage([report, { ...report, status: "skipped", mode: "none", error: "Stock file not found", failed: [], issues: [] }]);
    assert.match(html, /Обновлено товаров<b>2899 из 2900<\/b>/);
    assert.match(html, /Частично/);
    assert.match(html, /Без изменений<b>0<\/b>/);
    assert.match(html, /полная сверка/);
    assert.match(html, /111, 222/);
    assert.match(html, /&lt;b&gt;bad&lt;\/b&gt;/);
    assert.match(html, /Неверный остаток/);
    assert.match(html, /Stock file not found/);
    assert.doesNotMatch(html, /<b>bad<\/b>/);
  });

  it("shows an alarm and empty sections", () => {
    const html = renderStatusPage([
      { ...report, status: "skipped", error: "Stock file not found", failed: [], issues: [], source: { ...report.source, missing: true, modifiedAt: null } },
    ]);
    assert.match(html, /class="alarm">Stock file not found/);
    assert.match(html, /нет файла/);
    assert.match(html, /Не прошло в WB \(0\)<\/h2>\n<p>Нет<\/p>/);
  });

  it("marks a dry run", () => {
    assert.match(renderStatusPage([{ ...report, dryRun: true, status: "skipped" }]), /Пробный проход: в WB ничего не отправлено, к отправке 2900/);
  });

  it("handles an empty history", () => {
    const html = renderStatusPage([]);
    assert.match(html, /Проходов ещё не было/);
    assert.match(html, /<p>Пусто<\/p>/);
  });

  it("escapes HTML", () => {
    assert.equal(escapeHtml(`<a href="x">'&'</a>`), "&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;");
  });
});

describe("StatusServer", () => {
  const reports = new MemoryReports();
  let server: StatusServer;
  let base = "";

  before(async () => {
    captureLogs();
    await reports.save(report);
    server = new StatusServer(reports);
    base = `http://127.0.0.1:${await server.listen(0, "127.0.0.1")}`;
  });

  after(() => server.close());

  it("serves the page, JSON status and health", async () => {
    const page = await fetch(`${base}/`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get("content-type") ?? "", /text\/html/);
    assert.match(await page.text(), /Синхронизация остатков/);

    const status = (await (await fetch(`${base}/api/status`)).json()) as { last: SyncReport; history: SyncReport[] };
    assert.equal(status.last.updated, 2899);
    assert.equal(status.history.length, 1);

    assert.deepEqual(await (await fetch(`${base}/health`)).json(), { status: "ok" });
  });

  it("answers 404 and 405", async () => {
    assert.equal((await fetch(`${base}/nope`)).status, 404);
    assert.equal((await fetch(`${base}/`, { method: "POST" })).status, 405);
  });

  it("answers 500 when the history cannot be read", async () => {
    const broken = new StatusServer({ save: async () => undefined, history: () => Promise.reject(new Error("disk")) });
    const port = await broken.listen(0, "127.0.0.1");
    try {
      assert.equal((await fetch(`http://127.0.0.1:${port}/`)).status, 500);
    } finally {
      await broken.close();
    }
  });
});
