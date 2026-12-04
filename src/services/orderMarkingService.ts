import {
  codeFits,
  IN_ASSEMBLY,
  needsMarking,
  NEW_ORDER,
  type MarkedOrder,
  type MarkingReport,
  type NewOrder,
  type WaitingOrder,
} from "~/domain";
import { Logger } from "~/logger";
import type { MarkingCodeSource, MarkingLedger } from "~/repositories";
import type { Clock } from "~/shared";

export interface OrderSource {
  listNewOrders(): Promise<NewOrder[]>;
  orderStatuses(orderIds: readonly number[]): Promise<ReadonlyMap<number, string>>;
  attachSgtin(orderId: number, codes: readonly string[]): Promise<void>;
}

export type OrderMarkingDeps = {
  readonly orders: OrderSource;
  readonly codes: MarkingCodeSource;
  readonly ledger: MarkingLedger;
  readonly clock: Clock;
};

const NO_CODE = "В файле кодов нет свободного кода с GTIN этого товара";
const NOT_IN_ASSEMBLY = "Код готов, WB примет его, когда задание возьмут в сборку (статус confirm)";

export class OrderMarkingService {
  readonly #deps: OrderMarkingDeps;
  readonly #log = Logger.get();
  readonly #reported = new Map<number, string>();
  #last: MarkingReport | null = null;

  constructor(deps: OrderMarkingDeps) {
    this.#deps = deps;
  }

  last(): MarkingReport | null {
    return this.#last;
  }

  async run(): Promise<MarkingReport> {
    const checkedAt = new Date(this.#deps.clock.now()).toISOString();
    try {
      const [orders, codes, state] = await Promise.all([
        this.#deps.orders.listNewOrders(),
        this.#deps.codes.codes(),
        this.#deps.ledger.load(),
      ]);
      const done = new Map(state.marked.map((item) => [item.orderId, item]));
      const used = new Set(state.marked.map((item) => item.code));
      const tracked = new Map(state.tracked.map((order) => [order.id, order]));
      for (const order of orders.filter(needsMarking)) {
        if (!done.has(order.id)) tracked.set(order.id, order);
      }
      const statuses =
        tracked.size === 0 ? new Map<number, string>() : await this.#deps.orders.orderStatuses([...tracked.keys()]);
      const waiting: WaitingOrder[] = [];
      for (const order of tracked.values()) {
        const status = statuses.get(order.id) ?? NEW_ORDER;
        if (status !== NEW_ORDER && status !== IN_ASSEMBLY) {
          tracked.delete(order.id);
          this.#log.warn("marking.dropped", { orderId: order.id, article: order.article, status });
          continue;
        }
        const code = codes.find((candidate) => !used.has(candidate) && codeFits(candidate, order.skus));
        if (code === undefined) {
          waiting.push(this.#waiting(order, NO_CODE));
          continue;
        }
        used.add(code);
        if (status !== IN_ASSEMBLY) {
          waiting.push(this.#waiting(order, NOT_IN_ASSEMBLY));
          continue;
        }
        try {
          await this.#deps.orders.attachSgtin(order.id, [code]);
        } catch (error) {
          used.delete(code);
          waiting.push(this.#waiting(order, error instanceof Error ? error.message : String(error)));
          continue;
        }
        const item: MarkedOrder = { orderId: order.id, article: order.article, code, at: checkedAt };
        done.set(order.id, item);
        tracked.delete(order.id);
        this.#log.info("marking.attached", { orderId: order.id, article: order.article, skus: order.skus, code });
      }
      await this.#deps.ledger.save({ marked: [...done.values()], tracked: [...tracked.values()] });
      this.#last = {
        checkedAt,
        newOrders: orders.length,
        marked: [...done.values()],
        waiting,
        codesLeft: codes.filter((code) => !used.has(code)).length,
        error: null,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.#log.error("marking.failed", { error: message });
      this.#last = { ...emptyReport(checkedAt), ...this.#last, checkedAt, error: message };
    }
    return this.#last;
  }

  #waiting(order: NewOrder, reason: string): WaitingOrder {
    if (this.#reported.get(order.id) !== reason) {
      this.#reported.set(order.id, reason);
      this.#log.warn("marking.waiting", { orderId: order.id, article: order.article, skus: order.skus, reason });
    }
    return { orderId: order.id, article: order.article, skus: order.skus, reason };
  }
}

function emptyReport(checkedAt: string): MarkingReport {
  return { checkedAt, newOrders: 0, marked: [], waiting: [], codesLeft: 0, error: null };
}
