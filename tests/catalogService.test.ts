import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { CatalogService } from "../src/services/catalogService.ts";
import { captureLogs, card, FakeClock } from "./support/fakes.ts";

describe("CatalogService", () => {
  beforeEach(() => void captureLogs());

  it("caches the catalog for the TTL and reloads after it", async () => {
    const clock = new FakeClock(0);
    let loads = 0;
    const service = new CatalogService(
      {
        listAllCards: async () => {
          loads++;
          return [card(1, [[10, ["A", "B"]]])];
        },
      },
      1000,
      clock,
    );
    const first = await service.get();
    assert.equal(first.chrtIdOf("B"), 10);
    assert.deepEqual(first.chrtIds(), [10]);
    await service.get();
    assert.equal(loads, 1);
    clock.current += 1000;
    await service.get();
    assert.equal(loads, 2);
  });
});
