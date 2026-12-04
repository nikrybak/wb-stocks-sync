import type { SharedSizePolicy } from "~/config";

import { MAX_STOCK_AMOUNT, type RowIssue, type StockRecord, type StockUpdate } from ".";

export interface CatalogLookup {
  chrtIdOf(barcode: string): number | undefined;
  chrtIds(): number[];
  barcodesOf(chrtId: number): readonly string[];
}

export type Resolution = {
  readonly updates: StockUpdate[];
  readonly issues: RowIssue[];
};

export function resolveUpdates(
  records: readonly StockRecord[],
  catalog: CatalogLookup,
  policy: SharedSizePolicy,
  warehouseId: number,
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
    const amount = group.reduce((total, record) => total + record.amount, 0);
    if (amount > MAX_STOCK_AMOUNT) {
      issues.push(...group.map((record) => toIssue(record, "amount_too_large")));
      continue;
    }
    updates.push({ warehouseId, chrtId, amount, barcodes: group.map((record) => record.barcode) });
  }

  return { updates, issues: issues.sort((a, b) => a.line - b.line) };
}

export function fallbackUpdates(catalog: CatalogLookup, amount: number, warehouseId: number): StockUpdate[] {
  return catalog.chrtIds().map((chrtId) => ({ warehouseId, chrtId, amount, barcodes: catalog.barcodesOf(chrtId) }));
}

function toIssue(record: StockRecord, reason: RowIssue["reason"]): RowIssue {
  return { line: record.line, barcode: record.barcode, raw: `${record.barcode};${record.amount}`, reason };
}
