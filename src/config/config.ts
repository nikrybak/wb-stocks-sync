import { MAX_STOCK_AMOUNT } from "~/domain";

export type StalePolicy = "skip" | "fallback";
export type DuplicatePolicy = "reject" | "last";
export type SharedSizePolicy = "sum" | "reject";

export type WarehouseMapping = {
  readonly name: string;
  readonly id: number;
};

export type WbConfig = {
  readonly token: string;
  readonly contentApiUrl: string;
  readonly marketplaceApiUrl: string;
  readonly commonApiUrl: string;
  readonly warehouseId: number;
  readonly warehouses: readonly WarehouseMapping[];
  readonly batchSize: number;
  readonly contentIntervalMs: number;
  readonly marketplaceIntervalMs: number;
  readonly commonIntervalMs: number;
  readonly rateLimitMaxWaitMs: number;
  readonly requestTimeoutMs: number;
  readonly maxRetries: number;
};

export type SyncConfig = {
  readonly stockFilePath: string;
  readonly intervalMs: number;
  readonly staleAfterMs: number;
  readonly stalePolicy: StalePolicy;
  readonly fallbackAmount: number;
  readonly duplicatePolicy: DuplicatePolicy;
  readonly sharedSizePolicy: SharedSizePolicy;
  readonly catalogFullReloadMs: number;
  readonly concurrency: number;
  readonly resendAttempts: number;
  readonly resendDelayMs: number;
  readonly watchFile: boolean;
  readonly fullSyncIntervalMs: number;
};

export type MarkingConfig = {
  readonly codesPath: string;
  readonly ordersPollMs: number;
};

export type AppConfig = {
  readonly wb: WbConfig;
  readonly sync: SyncConfig;
  readonly marking: MarkingConfig;
  readonly statusPort: number;
  readonly dataDir: string;
  readonly logDir: string;
  readonly logLevel: LogLevelName;
  readonly logRetentionDays: number;
};

export type LogLevelName = "debug" | "info" | "warn" | "error";

export class ConfigError extends Error {
  readonly problems: readonly string[];

  constructor(problems: readonly string[]) {
    super(`Invalid configuration:\n- ${problems.join("\n- ")}`);
    this.name = "ConfigError";
    this.problems = problems;
  }
}

type Env = Readonly<Record<string, string | undefined>>;

class EnvReader {
  readonly #env: Env;
  readonly problems: string[] = [];

  constructor(env: Env) {
    this.#env = env;
  }

  #raw(name: string): string | undefined {
    const value = this.#env[name]?.trim();
    return value === undefined || value === "" ? undefined : value;
  }

  required(name: string): string {
    const value = this.#raw(name);
    if (value === undefined) {
      this.problems.push(`${name} is required`);
      return "";
    }
    return value;
  }

  url(name: string): string {
    const value = this.required(name);
    if (value === "") return value;
    if (!URL.canParse(value)) {
      this.problems.push(`${name} must be a valid URL`);
      return "";
    }
    return value.replace(/\/+$/, "");
  }

  int(name: string, fallback: number | undefined, min: number, max = Number.MAX_SAFE_INTEGER): number {
    const value = this.#raw(name);
    if (value === undefined) {
      if (fallback !== undefined) return fallback;
      this.problems.push(`${name} is required`);
      return min;
    }
    const parsed = Number(value);
    if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
      this.problems.push(`${name} must be an integer from ${min} to ${max}`);
      return min;
    }
    return parsed;
  }

  oneOf<const T extends string>(name: string, options: readonly T[], fallback: T): T {
    const value = this.#raw(name);
    if (value === undefined) return fallback;
    if (!(options as readonly string[]).includes(value)) {
      this.problems.push(`${name} must be one of: ${options.join(", ")}`);
      return fallback;
    }
    return value as T;
  }

  text(name: string, fallback: string): string {
    return this.#raw(name) ?? fallback;
  }

  warehouses(name: string): WarehouseMapping[] {
    const value = this.#raw(name);
    if (value === undefined) return [];
    const pairs = value.split(",").map((pair) => pair.split("=").map((part) => part.trim()));
    const valid = pairs.every(
      ([warehouse, id]) => warehouse !== undefined && warehouse !== "" && /^\d+$/.test(id ?? "") && Number(id) > 0,
    );
    if (!valid) {
      this.problems.push(`${name} must look like name=id,name=id`);
      return [];
    }
    return pairs.map(([warehouse, id]) => ({ name: warehouse ?? "", id: Number(id) }));
  }
}

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

export function loadConfig(env: Env): AppConfig {
  const read = new EnvReader(env);
  const config: AppConfig = {
    wb: {
      token: read.required("WB_TOKEN"),
      contentApiUrl: read.url("WB_CONTENT_API_URL"),
      marketplaceApiUrl: read.url("WB_MARKETPLACE_API_URL"),
      commonApiUrl: read.url("WB_COMMON_API_URL"),
      warehouseId: read.int("WB_WAREHOUSE_ID", undefined, 1),
      warehouses: read.warehouses("WB_WAREHOUSES"),
      batchSize: read.int("WB_BATCH_SIZE", 1000, 1, 1000),
      contentIntervalMs: read.int("WB_CONTENT_INTERVAL_MS", 600, 0),
      marketplaceIntervalMs: read.int("WB_MARKETPLACE_INTERVAL_MS", SECOND, 0),
      commonIntervalMs: read.int("WB_COMMON_INTERVAL_MS", SECOND, 0),
      rateLimitMaxWaitMs: read.int("WB_RATE_LIMIT_MAX_WAIT_MS", 10 * MINUTE, 0),
      requestTimeoutMs: read.int("WB_REQUEST_TIMEOUT_MS", 30 * SECOND, 1000),
      maxRetries: read.int("WB_MAX_RETRIES", 5, 0, 20),
    },
    sync: {
      stockFilePath: read.text("STOCK_FILE_PATH", "./exchange/stocks.csv"),
      intervalMs: read.int("SYNC_INTERVAL_MS", MINUTE, SECOND),
      staleAfterMs: read.int("STALE_AFTER_MS", 60 * MINUTE, MINUTE),
      stalePolicy: read.oneOf("STALE_POLICY", ["skip", "fallback"], "fallback"),
      fallbackAmount: read.int("FALLBACK_AMOUNT", 1, 0, MAX_STOCK_AMOUNT),
      duplicatePolicy: read.oneOf("DUPLICATE_POLICY", ["reject", "last"], "reject"),
      sharedSizePolicy: read.oneOf("SHARED_SIZE_POLICY", ["sum", "reject"], "sum"),
      catalogFullReloadMs: read.int("CATALOG_FULL_RELOAD_MS", 24 * HOUR, 0),
      concurrency: read.int("SYNC_CONCURRENCY", 20, 1, 100),
      resendAttempts: read.int("RESEND_ATTEMPTS", 3, 0, 100),
      resendDelayMs: read.int("RESEND_DELAY_MS", 5 * SECOND, 0),
      watchFile: read.oneOf("WATCH_FILE", ["true", "false"], "true") === "true",
      fullSyncIntervalMs: read.int("FULL_SYNC_INTERVAL_MS", 10 * MINUTE, 0),
    },
    marking: {
      codesPath: read.text("MARKING_CODES_PATH", "./exchange/коды_маркировки.txt"),
      ordersPollMs: read.int("ORDERS_POLL_MS", 10 * SECOND, 0),
    },
    statusPort: read.int("STATUS_PORT", 8380, 0, 65535),
    dataDir: read.text("DATA_DIR", "./data"),
    logDir: read.text("LOG_DIR", "./logs"),
    logLevel: read.oneOf("LOG_LEVEL", ["debug", "info", "warn", "error"], "info"),
    logRetentionDays: read.int("LOG_RETENTION_DAYS", 7, 0, 3650),
  };
  if (read.problems.length > 0) throw new ConfigError(read.problems);
  return config;
}
