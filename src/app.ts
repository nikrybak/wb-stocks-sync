import { join } from "node:path";
import type { AppConfig } from "./config/config.ts";
import { StatusServer } from "./http/statusServer.ts";
import { Logger } from "./logger/logger.ts";
import { FsStockFileRepository } from "./repositories/stockFileRepository.ts";
import { FileSyncReportRepository } from "./repositories/syncReportRepository.ts";
import { CatalogService } from "./services/catalogService.ts";
import { FileChangeWatcher } from "./services/fileWatcher.ts";
import { Scheduler } from "./services/scheduler.ts";
import { StockSyncService } from "./services/stockSyncService.ts";
import { type Clock, systemClock } from "./shared/clock.ts";
import { ApiGate, type GateState } from "./wb/apiGate.ts";
import { WbCommonApi } from "./wb/wbCommonApi.ts";
import { WbContentApi } from "./wb/wbContentApi.ts";
import { type FetchFn, WbHttpClient } from "./wb/wbHttpClient.ts";
import { WbMarketplaceApi } from "./wb/wbMarketplaceApi.ts";

export type AppDeps = {
  readonly fetchFn?: FetchFn;
  readonly clock?: Clock;
  readonly dryRun?: boolean;
};

export class App {
  readonly sync: StockSyncService;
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
        catalog: new CatalogService(new WbContentApi(client(config.wb.contentApiUrl, content)), config.sync.catalogFullReloadMs, clock),
        writer: this.#marketplace,
        reports,
        clock,
      },
      { ...config.sync, warehouseId: config.wb.warehouseId, batchSize: config.wb.batchSize, dryRun: deps.dryRun === true },
    );
    this.status = new StatusServer(reports, () => this.limits());
    this.scheduler = new Scheduler(() => this.sync.run(), config.sync.intervalMs);
    this.watcher = new FileChangeWatcher(config.sync.stockFilePath, () => this.scheduler.trigger());
  }

  limits(): GateState[] {
    return this.#gates.map((gate) => gate.state());
  }

  start(): void {
    this.scheduler.start();
    if (this.#config.sync.watchFile) this.watcher.start();
  }

  async stop(): Promise<void> {
    this.watcher.stop();
    await this.scheduler.stop();
    await this.status.close();
  }

  async preflight(): Promise<void> {
    const seller = await this.#common.sellerInfo();
    const warehouses = await this.#marketplace.listWarehouses();
    const warehouse = warehouses.find((item) => item.id === this.#config.wb.warehouseId);
    if (warehouse === undefined) {
      const known = warehouses.map((item) => `${item.id} (${item.name})`).join(", ");
      throw new Error(`Warehouse ${this.#config.wb.warehouseId} not found. Available: ${known}`);
    }
    this.#log.info("preflight.ok", { seller: seller.name, warehouse: warehouse.name, warehouseId: warehouse.id });
  }
}
