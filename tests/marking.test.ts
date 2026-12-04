import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";

import { codeFits, gtinOf, needsMarking, type MarkingState, type NewOrder } from "~/domain";
import { FileMarkingCodeSource, FileMarkingLedger, type MarkingLedger } from "~/repositories";
import { OrderMarkingService, type OrderSource } from "~/services";

import { captureLogs, FakeClock } from ".";

const MAIN_CODE = "010460000000001721TestSerial0193tail";
const OTHER_CODE = "010460000000002421OtherSerial93tail";
const STRANGER_CODE = "010460000000003121Stranger0193tail";

function order(id: number, sku: string, requiredMeta: string[] = ["sgtin"]): NewOrder {
  return { id, article: `A-${id}`, skus: [sku], warehouseId: 7, requiredMeta };
}

class FakeOrders implements OrderSource {
  readonly attached: [number, readonly string[]][] = [];
  newOrders: NewOrder[] = [];
  statuses = new Map<number, string>();
  failAttach: Error | null = null;
  failList: unknown = null;

  listNewOrders(): Promise<NewOrder[]> {
    if (this.failList !== null) return Promise.reject(this.failList as Error);
    return Promise.resolve(this.newOrders);
  }

  orderStatuses(orderIds: readonly number[]): Promise<ReadonlyMap<number, string>> {
    return Promise.resolve(
      new Map(orderIds.flatMap((id) => (this.statuses.has(id) ? [[id, this.statuses.get(id) ?? ""]] : []))),
    );
  }

  attachSgtin(orderId: number, codes: readonly string[]): Promise<void> {
    if (this.failAttach !== null) return Promise.reject(this.failAttach);
    this.attached.push([orderId, codes]);
    return Promise.resolve();
  }
}

class MemoryLedger implements MarkingLedger {
  state: MarkingState = { marked: [], tracked: [] };

  load(): Promise<MarkingState> {
    return Promise.resolve(this.state);
  }

  save(state: MarkingState): Promise<void> {
    this.state = state;
    return Promise.resolve();
  }
}

function setup(codes: string[] = [STRANGER_CODE, MAIN_CODE, OTHER_CODE]) {
  const orders = new FakeOrders();
  const ledger = new MemoryLedger();
  const service = new OrderMarkingService({
    orders,
    codes: { codes: () => Promise.resolve(codes) },
    ledger,
    clock: new FakeClock(),
  });
  return { orders, ledger, service };
}

describe("marking codes", () => {
  it("reads the GTIN and matches it to the order barcode", () => {
    assert.equal(gtinOf(MAIN_CODE), "04600000000017");
    assert.equal(gtinOf("garbage"), null);
    assert.equal(codeFits(MAIN_CODE, ["4600000000017"]), true);
    assert.equal(codeFits(MAIN_CODE, ["4600000000055"]), false);
    assert.equal(codeFits("garbage", ["4600000000017"]), false);
    assert.equal(needsMarking(order(1, "1")), true);
    assert.equal(needsMarking(order(1, "1", [])), false);
  });
});

describe("OrderMarkingService", () => {
  let logs: ReturnType<typeof captureLogs>;
  beforeEach(() => {
    logs = captureLogs();
  });

  it("keeps a fitting code for a new order and attaches it once the order is in assembly", async () => {
    const { orders, ledger, service } = setup();
    orders.newOrders = [order(1, "4600000000017"), order(2, "4600000000048"), order(3, "1", [])];
    orders.statuses.set(1, "new");

    const first = await service.run();
    assert.deepEqual(orders.attached, []);
    assert.deepEqual(
      first.waiting.map((item) => item.orderId),
      [1, 2],
    );
    assert.equal(first.codesLeft, 2);
    assert.deepEqual(
      ledger.state.tracked.map((item) => item.id),
      [1, 2],
    );

    orders.newOrders = [];
    orders.statuses.set(1, "confirm");
    const second = await service.run();
    assert.deepEqual(orders.attached, [[1, [MAIN_CODE]]]);
    assert.deepEqual(
      second.marked.map((item) => [item.orderId, item.code]),
      [[1, MAIN_CODE]],
    );
    assert.deepEqual(
      second.waiting.map((item) => item.orderId),
      [2],
    );
    assert.deepEqual(
      ledger.state.tracked.map((item) => item.id),
      [2],
    );
    assert.equal(logs.entries().filter((entry) => entry.message === "marking.attached").length, 1);

    await service.run();
    assert.equal(orders.attached.length, 1);
  });

  it("never gives one code to two orders", async () => {
    const { orders, service } = setup([MAIN_CODE]);
    orders.newOrders = [order(1, "4600000000017"), order(2, "4600000000017")];
    orders.statuses = new Map([
      [1, "confirm"],
      [2, "confirm"],
    ]);
    const report = await service.run();
    assert.deepEqual(orders.attached, [[1, [MAIN_CODE]]]);
    assert.deepEqual(
      report.waiting.map((item) => item.orderId),
      [2],
    );
    assert.equal(report.codesLeft, 0);
  });

  it("stops tracking cancelled orders", async () => {
    const { orders, ledger, service } = setup();
    ledger.state = { marked: [], tracked: [order(5, "4600000000017")] };
    orders.statuses.set(5, "cancel");
    const report = await service.run();
    assert.deepEqual(report.waiting, []);
    assert.deepEqual(ledger.state.tracked, []);
    assert.equal(logs.entries().at(-1)?.message, "marking.dropped");
  });

  it("keeps the order waiting and the code free when WB refuses the code", async () => {
    const { orders, service } = setup([MAIN_CODE]);
    orders.newOrders = [order(1, "4600000000017")];
    orders.statuses.set(1, "confirm");
    orders.failAttach = new Error("refused");
    const report = await service.run();
    assert.deepEqual(report.waiting[0]?.reason, "refused");
    assert.equal(report.codesLeft, 1);
  });

  it("reports a failed check and keeps the previous result", async () => {
    const { orders, service } = setup();
    orders.failList = "down";
    const report = await service.run();
    assert.equal(report.error, "down");
    assert.equal(service.last(), report);
    orders.failList = new Error("still down");
    assert.equal((await service.run()).error, "still down");
    assert.equal(logs.entries().at(-1)?.level, "error");
  });
});

describe("marking files", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "marking-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("reads codes line by line and treats a missing file as empty", async () => {
    const path = join(dir, "codes.txt");
    await writeFile(path, `﻿${MAIN_CODE}\r\n\n ${OTHER_CODE} \n`);
    assert.deepEqual(await new FileMarkingCodeSource(path).codes(), [MAIN_CODE, OTHER_CODE]);
    assert.deepEqual(await new FileMarkingCodeSource(join(dir, "none.txt")).codes(), []);
    await assert.rejects(new FileMarkingCodeSource(dir).codes());
  });

  it("saves and loads the marking state", async () => {
    const ledger = new FileMarkingLedger(join(dir, "data", "marking.json"));
    assert.deepEqual(await ledger.load(), { marked: [], tracked: [] });
    const state: MarkingState = {
      marked: [{ orderId: 1, article: "A", code: MAIN_CODE, at: "2026-12-05T10:00:00.000Z" }],
      tracked: [order(2, "4600000000048")],
    };
    await ledger.save(state);
    assert.deepEqual(await ledger.load(), state);
    assert.match(await readFile(join(dir, "data", "marking.json"), "utf8"), /4600000000048/);
    await assert.rejects(new FileMarkingLedger(dir).load());
  });
});
