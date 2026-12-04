import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import type { MemorySink } from "../src/logger/logger.ts";
import { type CardSource, CatalogService } from "../src/services/catalogService.ts";
import type { CardDto } from "../src/wb/dto.ts";
import type { CardChanges, CardsPosition } from "../src/wb/wbContentApi.ts";
import { captureLogs, card, FakeClock } from "./support/fakes.ts";

const HOUR = 3_600_000;

class ScriptedCards implements CardSource {
  readonly positions: Array<CardsPosition | null> = [];
  changes: Array<CardChanges | Error> = [];
  trash: CardDto[] = [];

  async listCardsChangedSince(position: CardsPosition | null): Promise<CardChanges> {
    this.positions.push(position);
    const next = this.changes.shift() ?? { cards: [], position };
    if (next instanceof Error) throw next;
    return next;
  }

  async listTrashedCards(): Promise<CardDto[]> {
    return this.trash;
  }
}

const at = (nmID: number) => ({ updatedAt: `2026-12-04T10:00:0${nmID}Z`, nmID });

describe("CatalogService", () => {
  let logs: MemorySink;

  beforeEach(() => {
    logs = captureLogs();
  });

  it("loads every card once and then applies only the changes since the last position", async () => {
    const source = new ScriptedCards();
    source.changes = [
      { cards: [card(1, [[10, ["A", "B"]]]), card(2, [[20, ["C"]]])], position: at(2) },
      { cards: [], position: at(2) },
      { cards: [card(2, [[20, ["C", "D"]]]), card(3, [[30, ["E"]]])], position: at(3) },
    ];
    const service = new CatalogService(source, 24 * HOUR, new FakeClock(0));

    const first = await service.get();
    assert.deepEqual(first.chrtIds(), [10, 20]);
    assert.equal(await service.get(), first);
    const third = await service.get();
    assert.deepEqual([third.chrtIdOf("D"), third.chrtIdOf("E"), third.barcodesOf(10)], [20, 30, ["A", "B"]]);
    assert.deepEqual(source.positions, [null, at(2), at(2)]);
    assert.match(logs.lines.join(), /catalog.changed.*"changed":2,"removed":0/);
  });

  it("drops cards moved to the trash", async () => {
    const source = new ScriptedCards();
    source.changes = [{ cards: [card(1, [[10, ["A"]]]), card(2, [[20, ["B"]]])], position: at(2) }];
    const service = new CatalogService(source, 24 * HOUR, new FakeClock(0));
    await service.get();
    source.trash = [card(2, []), card(9, [])];
    const catalog = await service.get();
    assert.deepEqual(catalog.chrtIds(), [10]);
    assert.equal(catalog.chrtIdOf("B"), undefined);
  });

  it("reloads everything after the full reload interval", async () => {
    const clock = new FakeClock(0);
    const source = new ScriptedCards();
    source.changes = [
      { cards: [card(1, [[10, ["A"]]])], position: at(1) },
      { cards: [card(5, [[50, ["Z"]]])], position: at(5) },
    ];
    const service = new CatalogService(source, HOUR, clock);
    await service.get();
    clock.current += HOUR;
    const catalog = await service.get();
    assert.deepEqual(catalog.chrtIds(), [50]);
    assert.deepEqual(source.positions, [null, null]);
  });

  it("keeps the catalog it has when WB fails and fails only without one", async () => {
    const clock = new FakeClock(0);
    const source = new ScriptedCards();
    source.changes = [new Error("down"), { cards: [card(1, [[10, ["A"]]])], position: at(1) }, new Error("still down"), new Error("reload down")];
    const service = new CatalogService(source, HOUR, clock);
    await assert.rejects(service.get(), /down/);
    const loaded = await service.get();
    assert.equal(await service.get(), loaded);
    clock.current += HOUR;
    assert.equal(await service.get(), loaded);
    assert.match(logs.lines.join(), /catalog.changes_failed.*still down/);
    assert.match(logs.lines.join(), /catalog.reload_failed.*reload down/);
  });

  it("reports non-error failures", async () => {
    const source = new ScriptedCards();
    source.changes = [{ cards: [card(1, [[10, ["A"]]])], position: at(1) }];
    source.listTrashedCards = () => Promise.reject("trash down");
    const service = new CatalogService(source, HOUR, new FakeClock(0));
    await service.get();
    await service.get();
    assert.match(logs.lines.join(), /catalog.changes_failed.*trash down/);
  });
});
