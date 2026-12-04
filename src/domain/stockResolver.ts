import type { SharedSizePolicy } from "../config/config.ts";
import type { RowIssue, StockRecord, StockUpdate } from "./types.ts";

export interface CatalogLookup {
  chrtIdOf(barcode: string): number | undefined;
  chrtIds(): number[];
  barcodesOf(chrtId: number): readonly string[];
}

export interface Resolution {
  readonly updates: StockUpdate[];
  readonly issues: RowIssue[];
}

export function resolveUpdates(
  records: readonly StockRecord[],
  catalog: CatalogLookup,
  policy: SharedSizePolicy,
): Resolution {
  const issues: RowIssue[] = [];
  const groups = new Map<number, StockRecord[]>();

  for (const record of records) {
    const chrtId = catalog.chrtIdOf(record.barcode);
    if (chrtId === undefined) {
      issues.push(toIssue(record, "unknown_barcode"));
      continue;
    }
    groups.set(chrtId, [...(groups.get(chrtId) ?? []), record]);
  }

  const updates: StockUpdate[] = [];
  for (const [chrtId, group] of groups) {
    if (group.length > 1 && policy === "reject") {
      issues.push(...group.map((record) => toIssue(record, "barcode_conflict")));
      continue;
    }
    updates.push({
      chrtId,
      amount: group.reduce((total, record) => total + record.amount, 0),
      barcodes: group.map((record) => record.barcode),
    });
  }

  return { updates, issues: issues.sort((a, b) => a.line - b.line) };
}

export function fallbackUpdates(catalog: CatalogLookup, amount: number): StockUpdate[] {
  return catalog.chrtIds().map((chrtId) => ({ chrtId, amount, barcodes: catalog.barcodesOf(chrtId) }));
}

function toIssue(record: StockRecord, reason: RowIssue["reason"]): RowIssue {
  return { line: record.line, barcode: record.barcode, raw: `${record.barcode};${record.amount}`, reason };
}
