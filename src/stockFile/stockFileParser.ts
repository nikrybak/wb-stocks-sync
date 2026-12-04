import type { DuplicatePolicy } from "~/config";
import { MAX_STOCK_AMOUNT, type ParsedStockFile, type RowIssue, type StockRecord } from "~/domain";

const SEPARATOR = ";";
const BARCODE = /^\d{6,32}$/;
const AMOUNT = /^\d{1,9}$/;

export function parseStockFile(content: string, duplicatePolicy: DuplicatePolicy): ParsedStockFile {
  const issues: RowIssue[] = [];
  const byBarcode = new Map<string, StockRecord>();
  const conflicted = new Set<string>();
  const lines = content.replace(/^\uFEFF/, "").split(/\r?\n/);
  let rows = 0;

  lines.forEach((rawLine, index) => {
    const line = index + 1;
    const raw = rawLine.trim();
    if (raw === "") return;
    const cells = raw.split(SEPARATOR).map((cell) => cell.trim());
    const barcode = cells[0] ?? "";
    const amount = cells[1] ?? "";
    if (index === 0 && !BARCODE.test(barcode)) return;
    rows++;
    if (cells.length !== 2) return void issues.push({ line, barcode, raw, reason: "malformed_line" });
    if (!BARCODE.test(barcode)) return void issues.push({ line, barcode, raw, reason: "invalid_barcode" });
    if (!AMOUNT.test(amount)) return void issues.push({ line, barcode, raw, reason: "invalid_amount" });
    if (Number(amount) > MAX_STOCK_AMOUNT) return void issues.push({ line, barcode, raw, reason: "amount_too_large" });

    const record: StockRecord = { barcode, amount: Number(amount), line };
    const previous = byBarcode.get(barcode);
    if (previous !== undefined && previous.amount !== record.amount) {
      issues.push({ line, barcode, raw, reason: "duplicate_conflict" });
      if (duplicatePolicy === "reject") conflicted.add(barcode);
    }
    byBarcode.set(barcode, record);
  });

  const records = [...byBarcode.values()].filter((record) => !conflicted.has(record.barcode));
  return { rows, records, issues };
}
