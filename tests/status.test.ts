import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import type { SyncReport } from "~/domain";
import { escapeHtml, renderStatusPage, StatusServer } from "~/http";

import { captureLogs, MemoryReports } from ".";

const report: SyncReport = {
  startedAt: "2026-12-05T10:00:00.000Z",
  finishedAt: "2026-12-05T10:00:03.000Z",
  status: "partial",
  mode: "file",
  dryRun: false,
  warehouseId: 100002,
  source: {
    path: "./exchange/stocks.csv",
    modifiedAt: "2026-12-05T09:59:00.000Z",
    ageMs: 60_000,
    missing: false,
    stale: false,
  },
  rows: 3038,
  sent: 2900,
  unchanged: 0,
  fullSync: true,
  updated: 2899,
  attempts: 1,
  failed: [{ warehouseId: 7, chrtId: 7, amount: 3, barcodes: ["111", "222"], code: "NotFound", message: "<b>bad</b>" }],
  issues: [{ line: 199, barcode: "4623967982486", raw: "4623967982486;", reason: "invalid_amount" }],
  error: null,
};

describe("renderStatusPage", () => {
  it("shows the last run, failures, file problems and history", () => {
    const html = renderStatusPage([
      report,
      { ...report, status: "skipped", mode: "none", error: "Stock file not found", failed: [], issues: [] },
    ]);
    assert.match(html, /Обновлено товаров<b>2899 из 2900<\/b>/);
    assert.match(html, /Частично/);
    assert.match(html, /Без изменений<b>0<\/b>/);
    assert.match(html, /полная сверка/);
    assert.match(html, /111, 222/);
    assert.match(html, /&lt;b&gt;bad&lt;\/b&gt;/);
    assert.match(html, /Неверный остаток/);
    assert.match(html, /Не прошло<b><span class="failed">1<\/span><\/b>/);
    assert.match(html, /Проблемных строк<b><span class="warn">1<\/span><\/b>/);
    assert.match(html, /Stock file not found/);
    assert.doesNotMatch(html, /<b>bad<\/b>/);
  });

  it("shows an alarm and empty sections", () => {
    const html = renderStatusPage([
      {
        ...report,
        status: "skipped",
        error: "Stock file not found",
        failed: [],
        issues: [],
        source: { ...report.source, missing: true, modifiedAt: null },
      },
    ]);
    assert.match(html, /class="alarm">Stock file not found/);
    assert.match(html, /нет файла/);
    assert.match(html, /Не прошло в WB \(0\)<\/h2>\n<p>Нет<\/p>/);
  });

  it("keeps a delivered fallback pass green and warns about the file", () => {
    const html = renderStatusPage([
      { ...report, status: "ok", mode: "fallback", error: "Stock file not found", failed: [], issues: [] },
    ]);
    assert.match(html, /class="ok">Успешно/);
    assert.match(html, /class="warn">Stock file not found/);
    assert.match(html, /Не прошло<b>0<\/b>/);
  });

  it("shows WB blocks, queues and counters per API", () => {
    const holds = { quota_exhausted: 2, rate_limited: 1, server_error: 1, network_error: 1 };
    const html = renderStatusPage(
      [report],
      [
        {
          name: "marketplace",
          intervalMs: 1250,
          queued: 3,
          busy: true,
          requests: 9,
          heldUntil: "2026-12-05T10:01:00.000Z",
          holdReason: "rate_limited",
          holds,
        },
        {
          name: "content",
          intervalMs: 600,
          queued: 0,
          busy: false,
          requests: 4,
          heldUntil: null,
          holdReason: null,
          holds,
        },
      ],
    );
    assert.match(
      html,
      /<td>marketplace<\/td><td><span class="alarm">до 05\.12\.2026, 13:01:00: 429, штраф WB<\/span><\/td><td>3<\/td><td>да<\/td><td>9<\/td><td>1<\/td><td>2<\/td><td>2<\/td><td>1250<\/td>/,
    );
    assert.match(html, /<td>content<\/td><td>свободно<\/td><td>0<\/td><td>нет<\/td>/);
    assert.match(renderStatusPage([report]), /Лимиты WB<\/h2>\n<p>Нет данных<\/p>/);
  });

  it("marks a dry run", () => {
    assert.match(
      renderStatusPage([{ ...report, dryRun: true, status: "skipped" }]),
      /Пробный проход: в WB ничего не отправлено, к отправке 2900/,
    );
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

  it("moves to the next free port when the configured one is busy", async () => {
    const taken = Number(new URL(base).port);
    const second = new StatusServer(new MemoryReports());
    const port = await second.listen(taken, "127.0.0.1");
    try {
      assert.ok(port > taken);
      assert.equal((await fetch(`http://127.0.0.1:${port}/health`)).status, 200);
    } finally {
      await second.close();
    }
  });

  it("skips ports that browsers refuse to open", async () => {
    const server = new StatusServer(new MemoryReports());
    const port = await server.listen(6000, "127.0.0.1");
    try {
      assert.ok(port > 6000);
      assert.equal((await fetch(`http://127.0.0.1:${port}/health`)).status, 200);
    } finally {
      await server.close();
    }
  });

  it("explains a port it cannot use", async () => {
    const broken = new StatusServer(new MemoryReports());
    await assert.rejects(broken.listen(8380, "256.0.0.1"), /cannot listen on 256\.0\.0\.1:8380 .*Set STATUS_PORT/);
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
