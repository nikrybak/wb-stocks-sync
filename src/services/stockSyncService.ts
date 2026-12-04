import type { SyncConfig, WarehouseMapping } from "~/config";
import {
  fallbackUpdates,
  resolveUpdates,
  type FailedUpdate,
  type RowIssue,
  type SourceState,
  type StockFileSnapshot,
  type StockRecord,
  type StockUpdate,
  type SyncMode,
  type SyncReport,
  type SyncStatus,
} from "~/domain";
import { Logger } from "~/logger";
import type { StockFileRepository, SyncReportRepository } from "~/repositories";
import type { Clock } from "~/shared";
import { parseStockFile } from "~/stockFile";
import { WbApiError, type StockItemError } from "~/wb";

import type { CatalogService } from ".";

export interface StockWriter {
  updateStocks(warehouseId: number, updates: readonly StockUpdate[]): Promise<StockItemError[]>;
}

export type StockSyncDeps = {
  readonly files: StockFileRepository;
  readonly catalog: CatalogService;
  readonly writer: StockWriter;
  readonly reports: SyncReportRepository;
  readonly clock: Clock;
};

export type StockSyncOptions = SyncConfig & {
  readonly warehouseId: number;
  readonly warehouses?: readonly WarehouseMapping[];
  readonly batchSize: number;
  readonly dryRun?: boolean;
};

export type SyncPlan = {
  readonly mode: SyncMode;
  readonly rows: number;
  readonly updates: readonly StockUpdate[];
  readonly issues: readonly RowIssue[];
  readonly skipReason: string | null;
};

type Delivery = {
  readonly sent: number;
  readonly unchanged: number;
  readonly fullSync: boolean;
  readonly updated: number;
  readonly failed: readonly FailedUpdate[];
  readonly attempts: number;
};

const NOTHING_SENT: Delivery = { sent: 0, unchanged: 0, fullSync: false, updated: 0, failed: [], attempts: 0 };

export class StockSyncService {
  readonly #deps: StockSyncDeps;
  readonly #options: StockSyncOptions;
  readonly #log = Logger.get();
  readonly #inWb = new Map<string, number>();
  #lastFullSyncAt: number | null = null;

  constructor(deps: StockSyncDeps, options: StockSyncOptions) {
    this.#deps = deps;
    this.#options = options;
  }

  async run(): Promise<SyncReport> {
    const startedAt = this.#isoNow();
    let source: SourceState = this.#sourceState(null);
    let report: SyncReport;
    try {
      const snapshot = await this.#deps.files.read();
      source = this.#sourceState(snapshot);
      const plan = await this.#plan(snapshot, source);
      const delivery = await this.#deliverChanges(plan.updates);
      report = this.#report(startedAt, source, plan, delivery, plan.skipReason);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.#log.error("sync.crashed", { error: message });
      report = this.#report(startedAt, source, emptyPlan("none"), NOTHING_SENT, message, "failed");
    }
    await this.#deps.reports.save(report);
    this.#log.info("sync.finished", {
      status: report.status,
      mode: report.mode,
      rows: report.rows,
      fullSync: report.fullSync,
      sent: report.sent,
      unchanged: report.unchanged,
      updated: report.updated,
      attempts: report.attempts,
      failed: report.failed.length,
      issues: report.issues.length,
      error: report.error,
    });
    return report;
  }

  async plan(): Promise<SyncPlan> {
    const snapshot = await this.#deps.files.read();
    return this.#plan(snapshot, this.#sourceState(snapshot));
  }

  async #plan(snapshot: StockFileSnapshot | null, source: SourceState): Promise<SyncPlan> {
    if (snapshot === null || source.stale) {
      const reason =
        snapshot === null ? "Stock file not found" : `Stock file is older than ${this.#options.staleAfterMs} ms`;
      if (this.#options.stalePolicy === "skip") return { ...emptyPlan("none"), skipReason: reason };
      const catalog = await this.#deps.catalog.get();
      return {
        ...emptyPlan("fallback"),
        updates: this.warehouseIds().flatMap((id) => fallbackUpdates(catalog, this.#options.fallbackAmount, id)),
        skipReason: reason,
      };
    }
    const parsed = parseStockFile(snapshot.content, this.#options.duplicatePolicy);
    const catalog = await this.#deps.catalog.get();
    const updates: StockUpdate[] = [];
    const issues: RowIssue[] = [...parsed.issues];
    for (const [name, records] of groupByWarehouse(parsed.records)) {
      const warehouseId = this.#warehouseIdOf(name);
      if (warehouseId === undefined) {
        issues.push(...records.map((record) => unknownWarehouse(record)));
        continue;
      }
      const resolved = resolveUpdates(records, catalog, this.#options.sharedSizePolicy, warehouseId);
      updates.push(...resolved.updates);
      issues.push(...resolved.issues);
    }
    return {
      mode: "file",
      rows: parsed.rows,
      updates,
      issues: issues.sort((a, b) => a.line - b.line),
      skipReason: null,
    };
  }

  warehouseIds(): number[] {
    return [...new Set([this.#options.warehouseId, ...(this.#options.warehouses ?? []).map((item) => item.id)])];
  }

  #warehouseIdOf(name: string): number | undefined {
    if (name === "") return this.#options.warehouseId;
    const wanted = name.toLowerCase();
    return (this.#options.warehouses ?? []).find((item) => item.name.toLowerCase() === wanted)?.id;
  }

  async #deliverChanges(updates: readonly StockUpdate[]): Promise<Delivery> {
    const startedAt = this.#deps.clock.now();
    const fullSync =
      this.#lastFullSyncAt === null || startedAt - this.#lastFullSyncAt >= this.#options.fullSyncIntervalMs;
    const changed = fullSync ? updates : updates.filter((update) => this.#inWb.get(keyOf(update)) !== update.amount);
    const unchanged = updates.length - changed.length;
    if (this.#options.dryRun === true) return { ...NOTHING_SENT, sent: changed.length, unchanged, fullSync };
    if (changed.length === 0) return { ...NOTHING_SENT, unchanged };

    let sending = changed;
    let failed = await this.#deliver(sending);
    let attempts = 1;
    while (failed.length > 0 && attempts <= this.#options.resendAttempts) {
      this.#log.warn("sync.resend_file", {
        attempt: attempts,
        failed: failed.length,
        delayMs: this.#options.resendDelayMs,
      });
      await this.#deps.clock.sleep(this.#options.resendDelayMs);
      sending = updates;
      failed = await this.#deliver(sending);
      attempts++;
    }
    const sentWholeFile = sending.length === updates.length;
    if (sentWholeFile) this.#lastFullSyncAt = startedAt;
    return {
      sent: sending.length,
      unchanged: updates.length - sending.length,
      fullSync: sentWholeFile,
      updated: sending.length - failed.length,
      failed,
      attempts,
    };
  }

  async #deliver(updates: readonly StockUpdate[]): Promise<FailedUpdate[]> {
    const failed = await this.#sendInParallel(updates);
    const failedKeys = new Set(failed.map((item) => keyOf(item)));
    for (const update of updates) {
      if (failedKeys.has(keyOf(update))) this.#inWb.delete(keyOf(update));
      else this.#inWb.set(keyOf(update), update.amount);
    }
    return failed;
  }

  async #sendInParallel(updates: readonly StockUpdate[]): Promise<FailedUpdate[]> {
    const batches: (readonly StockUpdate[])[] = [];
    for (const group of Map.groupBy(updates, (update) => update.warehouseId).values()) {
      for (let offset = 0; offset < group.length; offset += this.#options.batchSize) {
        batches.push(group.slice(offset, offset + this.#options.batchSize));
      }
    }
    const results: FailedUpdate[][] = [];
    let next = 0;
    const worker = async () => {
      for (let index = next++; index < batches.length; index = next++) {
        results[index] = await this.#sendBatch(batches[index] ?? []);
      }
    };
    await Promise.all(Array.from({ length: Math.min(this.#options.concurrency, batches.length) }, worker));
    return results.flat();
  }

  async #sendBatch(batch: readonly StockUpdate[]): Promise<FailedUpdate[]> {
    const rejected = new Map<number, FailedUpdate>();
    const warehouseId = batch[0]?.warehouseId ?? this.#options.warehouseId;
    let pending = batch;
    for (let attempt = 0; attempt < 2 && pending.length > 0; attempt++) {
      let errors: StockItemError[];
      try {
        errors = await this.#deps.writer.updateStocks(warehouseId, pending);
      } catch (error) {
        const { code, message } = describe(error);
        for (const update of pending) rejected.set(update.chrtId, { ...update, code, message });
        break;
      }
      if (errors.length === 0) break;
      const byChrt = new Map(errors.map((error) => [error.chrtId, error]));
      for (const update of pending) {
        const error = byChrt.get(update.chrtId);
        if (error !== undefined) rejected.set(update.chrtId, { ...update, code: error.code, message: error.message });
      }
      pending = pending.filter((update) => !byChrt.has(update.chrtId));
    }
    return [...rejected.values()];
  }

  #sourceState(snapshot: StockFileSnapshot | null): SourceState {
    const path = this.#deps.files.path;
    if (snapshot === null) return { path, modifiedAt: null, ageMs: null, missing: true, stale: true };
    const ageMs = Math.max(0, this.#deps.clock.now() - snapshot.modifiedAt.getTime());
    return {
      path,
      modifiedAt: snapshot.modifiedAt.toISOString(),
      ageMs,
      missing: false,
      stale: ageMs > this.#options.staleAfterMs,
    };
  }

  #report(
    startedAt: string,
    source: SourceState,
    plan: SyncPlan,
    delivery: Delivery,
    error: string | null,
    forced?: SyncStatus,
  ): SyncReport {
    return {
      startedAt,
      finishedAt: this.#isoNow(),
      status: forced ?? (this.#options.dryRun === true ? "skipped" : statusOf(plan, delivery)),
      mode: plan.mode,
      dryRun: this.#options.dryRun === true,
      warehouseId: this.#options.warehouseId,
      source,
      rows: plan.rows,
      sent: delivery.sent,
      unchanged: delivery.unchanged,
      fullSync: delivery.fullSync,
      updated: delivery.updated,
      attempts: delivery.attempts,
      failed: delivery.failed,
      issues: plan.issues,
      error,
    };
  }

  #isoNow(): string {
    return new Date(this.#deps.clock.now()).toISOString();
  }
}

function keyOf(update: StockUpdate): string {
  return `${update.warehouseId}:${update.chrtId}`;
}

function groupByWarehouse(records: readonly StockRecord[]): Map<string, StockRecord[]> {
  return Map.groupBy(records, (record) => record.warehouse);
}

function unknownWarehouse(record: StockRecord): RowIssue {
  return {
    line: record.line,
    barcode: record.barcode,
    raw: `${record.barcode};${record.warehouse};${record.amount}`,
    reason: "unknown_warehouse",
  };
}

function emptyPlan(mode: SyncMode): SyncPlan {
  return { mode, rows: 0, updates: [], issues: [], skipReason: null };
}

function statusOf(plan: SyncPlan, delivery: Delivery): SyncStatus {
  if (plan.mode === "none") return "skipped";
  if (delivery.sent > 0 && delivery.updated === 0) return "failed";
  if (delivery.failed.length > 0) return "partial";
  return "ok";
}

function describe(error: unknown): { code: string; message: string } {
  if (error instanceof WbApiError) return { code: error.code, message: error.message };
  return { code: "UnexpectedError", message: error instanceof Error ? error.message : String(error) };
}
