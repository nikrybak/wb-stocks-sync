import type { DuplicatePolicy } from "~/config";
import { MAX_STOCK_AMOUNT, type ParsedStockFile, type RowIssue, type StockRecord } from "~/domain";

const SEPARATOR = ";";
const BARCODE = /^\d{6,32}$/;
const AMOUNT = /^\d{1,9}$/;
const WITHOUT_WAREHOUSE = 2;
const WITH_WAREHOUSE = 3;

export function parseStockFile(content: string, duplicatePolicy: DuplicatePolicy): ParsedStockFile {
  const issues: RowIssue[] = [];
  const byKey = new Map<string, StockRecord>();
  const conflicted = new Set<string>();
  const lines = content.replace(/^\uFEFF/, "").split(/\r?\n/);
  let rows = 0;

  lines.forEach((rawLine, index) => {
    const line = index + 1;
    const raw = rawLine.trim();
    if (raw === "") return;
    const cells = raw.split(SEPARATOR).map((cell) => cell.trim());
    const barcode = cells[0] ?? "";
    const warehouse = cells.length === WITH_WAREHOUSE ? (cells[1] ?? "") : "";
    const amount = cells.at(-1) ?? "";
    if (index === 0 && !BARCODE.test(barcode)) return;
    rows++;
    if (cells.length !== WITHOUT_WAREHOUSE && cells.length !== WITH_WAREHOUSE) {
      return void issues.push({ line, barcode, raw, reason: "malformed_line" });
    }
    if (!BARCODE.test(barcode)) return void issues.push({ line, barcode, raw, reason: "invalid_barcode" });
    if (!AMOUNT.test(amount)) return void issues.push({ line, barcode, raw, reason: "invalid_amount" });
    if (Number(amount) > MAX_STOCK_AMOUNT) return void issues.push({ line, barcode, raw, reason: "amount_too_large" });

    const record: StockRecord = { barcode, warehouse, amount: Number(amount), line };
    const key = `${warehouse};${barcode}`;
    const previous = byKey.get(key);
    if (previous !== undefined && previous.amount !== record.amount) {
      issues.push({ line, barcode, raw, reason: "duplicate_conflict" });
      if (duplicatePolicy === "reject") conflicted.add(key);
    }
    byKey.set(key, record);
  });

  const records = [...byKey].filter(([key]) => !conflicted.has(key)).map(([, record]) => record);
  return { rows, records, issues };
}
