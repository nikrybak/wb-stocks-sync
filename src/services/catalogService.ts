import { Logger } from "../logger/logger.ts";
import type { CardDto } from "../wb/dto.ts";
import { type CatalogSize, toCatalogSizes } from "../wb/mappers.ts";
import type { Clock } from "../wb/rateLimiter.ts";

export interface CardSource {
  listAllCards(): Promise<CardDto[]>;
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
  readonly #ttlMs: number;
  readonly #clock: Clock;
  readonly #log = Logger.get();
  #cached: { catalog: Catalog; loadedAt: number } | undefined;

  constructor(source: CardSource, ttlMs: number, clock: Clock) {
    this.#source = source;
    this.#ttlMs = ttlMs;
    this.#clock = clock;
  }

  async get(): Promise<Catalog> {
    const cached = this.#cached;
    if (cached !== undefined && this.#clock.now() - cached.loadedAt < this.#ttlMs) return cached.catalog;
    return this.refresh();
  }

  async refresh(): Promise<Catalog> {
    const catalog = new Catalog(toCatalogSizes(await this.#source.listAllCards()));
    this.#cached = { catalog, loadedAt: this.#clock.now() };
    this.#log.info("catalog.loaded", { sizes: catalog.size });
    return catalog;
  }
}
