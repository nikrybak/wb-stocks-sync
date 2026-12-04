import type { FailedUpdate, MarkingReport, RowIssue, SyncReport } from "~/domain";
import type { GateState, HoldReason } from "~/wb";

const ISSUE_LABELS: Readonly<Record<RowIssue["reason"], string>> = {
  malformed_line: "Битая строка",
  invalid_barcode: "Неверный баркод",
  invalid_amount: "Неверный остаток",
  amount_too_large: "Остаток больше 100000, WB не примет",
  duplicate_conflict: "Баркод повторяется с другим остатком",
  unknown_barcode: "Баркода нет в карточках WB",
  barcode_conflict: "Несколько баркодов одного размера",
  unknown_warehouse: "Склад не указан в WB_WAREHOUSES",
};

const HOLD_LABELS: Readonly<Record<HoldReason, string>> = {
  quota_exhausted: "квота исчерпана",
  rate_limited: "429, штраф WB",
  server_error: "ошибка сервера WB",
  network_error: "сеть",
};

const STATUS_LABELS: Readonly<Record<SyncReport["status"], string>> = {
  ok: "Успешно",
  partial: "Частично",
  failed: "Ошибка",
  skipped: "Пропущен",
};

export function escapeHtml(value: unknown): string {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function renderStatusPage(
  history: readonly SyncReport[],
  limits: readonly GateState[] = [],
  marking: MarkingReport | null = null,
): string {
  const last = history[0];
  return `<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="refresh" content="30">
<title>Остатки WB</title>
<style>
body{font:14px/1.5 system-ui,sans-serif;margin:0 auto;padding:16px;max-width:1100px;color:#1d1d1f;background:#fafafa}
h1{font-size:22px}h2{font-size:17px;margin-top:28px}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:12px}
.card{background:#fff;border:1px solid #e3e3e8;border-radius:10px;padding:12px}
.card b{display:block;font-size:22px}
.ok{color:#1a7f37}.partial,.warn{color:#9a6700}.failed,.alarm{color:#cf222e}.skipped{color:#6e7781}
table{border-collapse:collapse;width:100%;background:#fff}
td,th{border:1px solid #e3e3e8;padding:6px 8px;text-align:left;vertical-align:top}
.alarm{border:1px solid #cf222e;background:#fff5f5;border-radius:10px;padding:12px}
p.warn{border:1px solid #d4a72c;background:#fff8c5;border-radius:10px;padding:12px}
</style>
</head>
<body>
<h1>Синхронизация остатков Wildberries</h1>
${last === undefined ? "<p>Проходов ещё не было</p>" : renderLast(last)}
<h2>Маркировка Честного знака</h2>
${renderMarking(marking)}
<h2>Лимиты WB</h2>
${renderLimits(limits)}
<h2>История проходов</h2>
${renderHistory(history)}
</body>
</html>`;
}

function renderLast(report: SyncReport): string {
  const tone = report.status === "ok" ? "warn" : "alarm";
  const alarm = report.error === null ? "" : `<p class="${tone}">${escapeHtml(report.error)}</p>`;
  const dryRun = report.dryRun
    ? `<p class="alarm">Пробный проход: в WB ничего не отправлено, к отправке ${report.sent}</p>`
    : "";
  return `${alarm}${dryRun}
<div class="cards">
${card("Последний проход", formatTime(report.finishedAt))}
${card("Статус", `<span class="${report.status}">${STATUS_LABELS[report.status]}</span>`)}
${card("Обновлено товаров", `${report.updated} из ${report.sent}`)}
${card("Без изменений", String(report.unchanged))}
${card("Не прошло", count(report.failed.length, "failed"))}
${card("Проблемных строк", count(report.issues.length, "warn"))}
${card("Файл выгрузки", report.source.missing ? "нет файла" : formatTime(report.source.modifiedAt))}
</div>
<p>Склад WB: ${report.warehouseId} · режим: ${escapeHtml(report.mode)}${report.fullSync ? " · полная сверка" : ""} · отправок файла: ${report.attempts} · строк в файле: ${report.rows} · файл: ${escapeHtml(report.source.path)}</p>
<h2>Не прошло в WB (${report.failed.length})</h2>
${renderFailed(report.failed)}
<h2>Проблемные строки файла (${report.issues.length})</h2>
${renderIssues(report.issues)}`;
}

function renderFailed(failed: readonly FailedUpdate[]): string {
  if (failed.length === 0) return "<p>Нет</p>";
  const rows = failed
    .map(
      (item) =>
        `<tr><td>${escapeHtml(item.barcodes.join(", "))}</td><td>${item.chrtId}</td><td>${item.amount}</td><td>${escapeHtml(item.code)}</td><td>${escapeHtml(item.message)}</td></tr>`,
    )
    .join("");
  return `<table><tr><th>Баркоды</th><th>chrtId</th><th>Остаток</th><th>Код</th><th>Ошибка</th></tr>${rows}</table>`;
}

function renderIssues(issues: readonly RowIssue[]): string {
  if (issues.length === 0) return "<p>Нет</p>";
  const rows = issues
    .map(
      (issue) =>
        `<tr><td>${issue.line}</td><td>${escapeHtml(issue.raw)}</td><td>${ISSUE_LABELS[issue.reason]}</td></tr>`,
    )
    .join("");
  return `<table><tr><th>Строка</th><th>Содержимое</th><th>Причина</th></tr>${rows}</table>`;
}

function renderHistory(history: readonly SyncReport[]): string {
  if (history.length === 0) return "<p>Пусто</p>";
  const rows = history
    .map(
      (report) =>
        `<tr><td>${formatTime(report.finishedAt)}</td><td class="${report.status}">${STATUS_LABELS[report.status]}</td><td>${report.updated} / ${report.sent}</td><td>${report.failed.length}</td><td>${report.issues.length}</td><td>${escapeHtml(report.error ?? "")}</td></tr>`,
    )
    .join("");
  return `<table><tr><th>Время</th><th>Статус</th><th>Обновлено</th><th>Не прошло</th><th>Проблемных строк</th><th>Ошибка</th></tr>${rows}</table>`;
}

function count(value: number, tone: string): string {
  return value === 0 ? "0" : `<span class="${tone}">${value}</span>`;
}

function card(title: string, value: string): string {
  return `<div class="card">${title}<b>${value}</b></div>`;
}

function formatTime(iso: string | null): string {
  if (iso === null) return "-";
  return escapeHtml(new Date(iso).toLocaleString("ru-RU", { timeZone: "Europe/Moscow" }));
}

function renderMarking(marking: MarkingReport | null): string {
  if (marking === null) return "<p>Заданий ещё не проверяли</p>";
  const error = marking.error === null ? "" : `<p class="alarm">${escapeHtml(marking.error)}</p>`;
  const marked = marking.marked
    .map(
      (item) =>
        `<tr><td>${item.orderId}</td><td>${escapeHtml(item.article)}</td><td class="ok">код передан</td><td>${escapeHtml(item.code)}</td></tr>`,
    )
    .join("");
  const waiting = marking.waiting
    .map(
      (item) =>
        `<tr><td>${item.orderId}</td><td>${escapeHtml(item.article)}</td><td class="failed">ждёт код</td><td>${escapeHtml(item.reason)}</td></tr>`,
    )
    .join("");
  return `${error}<p>Проверено: ${formatTime(marking.checkedAt)} · новых заданий: ${marking.newOrders} · свободных кодов: ${marking.codesLeft}</p>
<table><tr><th>Задание</th><th>Артикул</th><th>Состояние</th><th>Код или причина</th></tr>${marked}${waiting}</table>`;
}

function renderLimits(limits: readonly GateState[]): string {
  if (limits.length === 0) return "<p>Нет данных</p>";
  const rows = limits.map((gate) => {
    const hold =
      gate.heldUntil === null || gate.holdReason === null
        ? "свободно"
        : `<span class="alarm">до ${formatTime(gate.heldUntil)}: ${HOLD_LABELS[gate.holdReason]}</span>`;
    return `<tr><td>${escapeHtml(gate.name)}</td><td>${hold}</td><td>${gate.queued}</td><td>${gate.busy ? "да" : "нет"}</td><td>${gate.requests}</td><td>${gate.holds.rate_limited}</td><td>${gate.holds.quota_exhausted}</td><td>${gate.holds.server_error + gate.holds.network_error}</td><td>${gate.intervalMs}</td></tr>`;
  });
  return `<table><tr><th>API</th><th>Состояние</th><th>В очереди</th><th>Запрос в работе</th><th>Запросов</th><th>429</th><th>Квота</th><th>Сбои</th><th>Интервал, мс</th></tr>${rows.join("")}</table>`;
}
