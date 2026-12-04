import type { StockUpdate, SyncMode } from "~/domain";
import { Logger } from "~/logger";

import type { SyncPlan } from ".";

const LOGGED_MISMATCHES = 50;

export interface StockPlanner {
  plan(): Promise<SyncPlan>;
}

export interface StockReader {
  getStocks(warehouseId: number, chrtIds: readonly number[]): Promise<ReadonlyMap<number, number>>;
}

export type StockMismatch = {
  readonly chrtId: number;
  readonly barcodes: readonly string[];
  readonly expected: number;
  readonly actual: number;
};

export type VerifyReport = {
  readonly mode: SyncMode;
  readonly checked: number;
  readonly matched: number;
  readonly mismatches: readonly StockMismatch[];
};

export class StockVerifier {
  readonly #planner: StockPlanner;
  readonly #reader: StockReader;
  readonly #warehouseId: number;
  readonly #log = Logger.get();

  constructor(planner: StockPlanner, reader: StockReader, warehouseId: number) {
    this.#planner = planner;
    this.#reader = reader;
    this.#warehouseId = warehouseId;
  }

  async run(): Promise<VerifyReport> {
    const plan = await this.#planner.plan();
    const inWb = await this.#reader.getStocks(
      this.#warehouseId,
      plan.updates.map((update) => update.chrtId),
    );
    const mismatches = plan.updates.flatMap((update) => mismatchOf(update, inWb.get(update.chrtId) ?? 0));
    const report: VerifyReport = {
      mode: plan.mode,
      checked: plan.updates.length,
      matched: plan.updates.length - mismatches.length,
      mismatches,
    };
    const fields = {
      mode: report.mode,
      checked: report.checked,
      matched: report.matched,
      mismatched: mismatches.length,
      mismatches: mismatches.slice(0, LOGGED_MISMATCHES),
    };
    if (mismatches.length === 0) this.#log.info("verify.finished", fields);
    else this.#log.error("verify.finished", fields);
    return report;
  }
}

function mismatchOf(update: StockUpdate, actual: number): StockMismatch[] {
  if (update.amount === actual) return [];
  return [{ chrtId: update.chrtId, barcodes: update.barcodes, expected: update.amount, actual }];
}
