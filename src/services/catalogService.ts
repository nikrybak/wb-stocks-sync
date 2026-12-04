import { Logger } from "../logger/logger.ts";
import type { Clock } from "../shared/clock.ts";
import type { CardDto } from "../wb/dto.ts";
import { type CatalogSize, toCatalogSizes } from "../wb/mappers.ts";
import type { CardChanges, CardsPosition } from "../wb/wbContentApi.ts";

export interface CardSource {
  listCardsChangedSince(position: CardsPosition | null): Promise<CardChanges>;
  listTrashedCards(): Promise<CardDto[]>;
}

export class Catalog {
  readonly #byBarcode = new Map<string, number>();
  readonly #barcodesByChrt = new Map<number, string[]>();

  constructor(sizes: readonly CatalogSize[]) {
    for (const size of sizes) {
      this.#barcodesByChrt.set(size.chrtId, [...size.barcodes]);
      for (const barcode of size.barcodes) this.#byBarcode.set(barcode, size.chrtId);
    }
  }

  chrtIdOf(barcode: string): number | undefined {
    return this.#byBarcode.get(barcode);
  }

  barcodesOf(chrtId: number): readonly string[] {
    return this.#barcodesByChrt.get(chrtId) ?? [];
  }

  chrtIds(): number[] {
    return [...this.#barcodesByChrt.keys()];
  }

  get size(): number {
    return this.#barcodesByChrt.size;
  }
}

export class CatalogService {
  readonly #source: CardSource;
  readonly #fullReloadMs: number;
  readonly #clock: Clock;
  readonly #log = Logger.get();
  readonly #cards = new Map<number, CardDto>();
  #position: CardsPosition | null = null;
  #catalog: Catalog | undefined;
  #loadedAt = 0;

  constructor(source: CardSource, fullReloadMs: number, clock: Clock) {
    this.#source = source;
    this.#fullReloadMs = fullReloadMs;
    this.#clock = clock;
  }

  async get(): Promise<Catalog> {
    const current = this.#catalog;
    if (current === undefined) return this.#loadAll();
    if (this.#clock.now() - this.#loadedAt >= this.#fullReloadMs) return this.#keepOnFailure(current, "catalog.reload_failed", () => this.#loadAll());
    return this.#keepOnFailure(current, "catalog.changes_failed", () => this.#applyChanges(current));
  }

  async #loadAll(): Promise<Catalog> {
    const startedAt = this.#clock.now();
    const { cards, position } = await this.#source.listCardsChangedSince(null);
    this.#cards.clear();
    for (const card of cards) this.#cards.set(card.nmID, card);
    this.#position = position;
    this.#loadedAt = startedAt;
    const catalog = this.#rebuild();
    this.#log.info("catalog.loaded", { cards: this.#cards.size, sizes: catalog.size });
    return catalog;
  }

  async #applyChanges(current: Catalog): Promise<Catalog> {
    const changes = await this.#source.listCardsChangedSince(this.#position);
    const trashed = await this.#source.listTrashedCards();
    const removed = trashed.filter((card) => this.#cards.delete(card.nmID)).length;
    for (const card of changes.cards) this.#cards.set(card.nmID, card);
    this.#position = changes.position;
    if (changes.cards.length === 0 && removed === 0) return current;
    const catalog = this.#rebuild();
    this.#log.info("catalog.changed", { changed: changes.cards.length, removed, cards: this.#cards.size, sizes: catalog.size });
    return catalog;
  }

  async #keepOnFailure(current: Catalog, event: string, load: () => Promise<Catalog>): Promise<Catalog> {
    try {
      return await load();
    } catch (error) {
      this.#log.warn(event, { error: error instanceof Error ? error.message : String(error), sizes: current.size });
      return current;
    }
  }

  #rebuild(): Catalog {
    this.#catalog = new Catalog(toCatalogSizes([...this.#cards.values()]));
    return this.#catalog;
  }
}
