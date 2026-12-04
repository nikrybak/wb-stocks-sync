import { join } from "node:path";

import type { AppConfig } from "~/config";
import { StatusServer } from "~/http";
import { Logger } from "~/logger";
import {
  FileMarkingCodeSource,
  FileMarkingLedger,
  FileSyncReportRepository,
  FsStockFileRepository,
} from "~/repositories";
import {
  CatalogService,
  FileChangeWatcher,
  OrderMarkingService,
  Scheduler,
  StockSyncService,
  StockVerifier,
} from "~/services";
import { systemClock, type Clock } from "~/shared";
import { ApiGate, WbCommonApi, WbContentApi, WbHttpClient, WbMarketplaceApi, type FetchFn, type GateState } from "~/wb";

export type AppDeps = {
  readonly fetchFn?: FetchFn;
  readonly clock?: Clock;
  readonly dryRun?: boolean;
};

export class App {
  readonly sync: StockSyncService;
  readonly verifier: StockVerifier;
  readonly marking: OrderMarkingService;
  readonly markingScheduler: Scheduler;
  readonly status: StatusServer;
  readonly scheduler: Scheduler;
  readonly watcher: FileChangeWatcher;
  readonly #config: AppConfig;
  readonly #common: WbCommonApi;
  readonly #marketplace: WbMarketplaceApi;
  readonly #gates: readonly ApiGate[];
  readonly #log = Logger.get();

  constructor(config: AppConfig, deps: AppDeps = {}) {
    this.#config = config;
    const clock = deps.clock ?? systemClock;
    const content = new ApiGate("content", config.wb.contentIntervalMs, clock);
    const marketplace = new ApiGate("marketplace", config.wb.marketplaceIntervalMs, clock);
    const common = new ApiGate("common", config.wb.commonIntervalMs, clock);
    this.#gates = [content, marketplace, common];
    const client = (baseUrl: string, gate: ApiGate) =>
      new WbHttpClient({
        baseUrl,
        token: config.wb.token,
        timeoutMs: config.wb.requestTimeoutMs,
        limits: { maxRetries: config.wb.maxRetries, rateLimitMaxWaitMs: config.wb.rateLimitMaxWaitMs },
        gate,
        clock,
        ...(deps.fetchFn === undefined ? {} : { fetchFn: deps.fetchFn }),
      });
    this.#common = new WbCommonApi(client(config.wb.commonApiUrl, common));
    this.#marketplace = new WbMarketplaceApi(client(config.wb.marketplaceApiUrl, marketplace));
    const reports = new FileSyncReportRepository(join(config.dataDir, "reports.json"));
    this.sync = new StockSyncService(
      {
        files: new FsStockFileRepository(config.sync.stockFilePath),
        catalog: new CatalogService(
          new WbContentApi(client(config.wb.contentApiUrl, content)),
          config.sync.catalogFullReloadMs,
          clock,
        ),
        writer: this.#marketplace,
        reports,
        clock,
      },
      {
        ...config.sync,
        warehouseId: config.wb.warehouseId,
        warehouses: config.wb.warehouses,
        batchSize: config.wb.batchSize,
        dryRun: deps.dryRun === true,
      },
    );
    this.verifier = new StockVerifier(this.sync, this.#marketplace);
    this.marking = new OrderMarkingService({
      orders: this.#marketplace,
      codes: new FileMarkingCodeSource(config.marking.codesPath),
      ledger: new FileMarkingLedger(join(config.dataDir, "marking.json")),
      clock,
    });
    this.markingScheduler = new Scheduler(() => this.marking.run(), Math.max(config.marking.ordersPollMs, 1));
    this.status = new StatusServer(
      reports,
      () => this.limits(),
      () => this.marking.last(),
    );
    this.scheduler = new Scheduler(() => this.sync.run(), config.sync.intervalMs);
    this.watcher = new FileChangeWatcher(config.sync.stockFilePath, () => {
      this.scheduler.trigger();
    });
  }

  limits(): GateState[] {
    return this.#gates.map((gate) => gate.state());
  }

  start(): void {
    this.scheduler.start();
    if (this.#config.marking.ordersPollMs > 0) this.markingScheduler.start();
    if (this.#config.sync.watchFile) this.watcher.start();
  }

  async stop(): Promise<void> {
    this.watcher.stop();
    await this.scheduler.stop();
    await this.markingScheduler.stop();
    await this.status.close();
  }

  async preflight(): Promise<void> {
    const seller = await this.#common.sellerInfo();
    const warehouses = await this.#marketplace.listWarehouses();
    const wanted = this.sync.warehouseIds();
    const missing = wanted.filter((id) => !warehouses.some((item) => item.id === id));
    if (missing.length > 0) {
      const known = warehouses.map((item) => `${item.id} (${item.name})`).join(", ");
      throw new Error(`Warehouse ${missing.join(", ")} not found. Available: ${known}`);
    }
    const names = warehouses.filter((item) => wanted.includes(item.id)).map((item) => `${item.id} (${item.name})`);
    this.#log.info("preflight.ok", { seller: seller.name, warehouses: names });
  }
}
