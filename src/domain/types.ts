export type IssueReason =
  | "malformed_line"
  | "invalid_barcode"
  | "invalid_amount"
  | "amount_too_large"
  | "duplicate_conflict"
  | "unknown_barcode"
  | "barcode_conflict"
  | "unknown_warehouse";

export type StockRecord = {
  readonly barcode: string;
  readonly warehouse: string;
  readonly amount: number;
  readonly line: number;
};

export type RowIssue = {
  readonly line: number;
  readonly barcode: string;
  readonly raw: string;
  readonly reason: IssueReason;
};

export type ParsedStockFile = {
  readonly rows: number;
  readonly records: readonly StockRecord[];
  readonly issues: readonly RowIssue[];
};

export type StockUpdate = {
  readonly warehouseId: number;
  readonly chrtId: number;
  readonly amount: number;
  readonly barcodes: readonly string[];
};

export type FailedUpdate = StockUpdate & {
  readonly code: string;
  readonly message: string;
};

export type StockFileSnapshot = {
  readonly content: string;
  readonly modifiedAt: Date;
};

export type SyncStatus = "ok" | "partial" | "failed" | "skipped";
export type SyncMode = "file" | "fallback" | "none";

export type SourceState = {
  readonly path: string;
  readonly modifiedAt: string | null;
  readonly ageMs: number | null;
  readonly missing: boolean;
  readonly stale: boolean;
};

export type SyncReport = {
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
};
