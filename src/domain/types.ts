export type IssueReason =
  | "malformed_line"
  | "invalid_barcode"
  | "invalid_amount"
  | "duplicate_conflict"
  | "unknown_barcode"
  | "barcode_conflict";

export interface StockRecord {
  readonly barcode: string;
  readonly amount: number;
  readonly line: number;
}

export interface RowIssue {
  readonly line: number;
  readonly barcode: string;
  readonly raw: string;
  readonly reason: IssueReason;
}

export interface ParsedStockFile {
  readonly rows: number;
  readonly records: readonly StockRecord[];
  readonly issues: readonly RowIssue[];
}

export interface StockUpdate {
  readonly chrtId: number;
  readonly amount: number;
  readonly barcodes: readonly string[];
}

export interface FailedUpdate extends StockUpdate {
  readonly code: string;
  readonly message: string;
}

export interface StockFileSnapshot {
  readonly content: string;
  readonly modifiedAt: Date;
}

export type SyncStatus = "ok" | "partial" | "failed" | "skipped";
export type SyncMode = "file" | "fallback" | "none";

export interface SourceState {
  readonly path: string;
  readonly modifiedAt: string | null;
  readonly ageMs: number | null;
  readonly missing: boolean;
  readonly stale: boolean;
}

export interface SyncReport {
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly status: SyncStatus;
  readonly mode: SyncMode;
  readonly dryRun: boolean;
  readonly warehouseId: number;
  readonly source: SourceState;
  readonly rows: number;
  readonly sent: number;
  readonly unchanged: number;
  readonly fullSync: boolean;
  readonly updated: number;
  readonly attempts: number;
  readonly failed: readonly FailedUpdate[];
  readonly issues: readonly RowIssue[];
  readonly error: string | null;
}
