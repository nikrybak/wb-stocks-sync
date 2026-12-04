import type { StockFileSnapshot, SyncReport } from "../../src/domain/types.ts";
import { Logger, MemorySink } from "../../src/logger/logger.ts";
import type { StockFileRepository } from "../../src/repositories/stockFileRepository.ts";
import type { SyncReportRepository } from "../../src/repositories/syncReportRepository.ts";
import type { Clock } from "../../src/wb/rateLimiter.ts";
import type { FetchFn } from "../../src/wb/wbHttpClient.ts";

export class FakeClock implements Clock {
  current: number;
  readonly sleeps: number[] = [];

  constructor(start = Date.parse("2026-12-05T10:00:00Z")) {
    this.current = start;
  }

  now(): number {
    return this.current;
  }

  async sleep(ms: number): Promise<void> {
    this.sleeps.push(ms);
    this.current += ms;
  }
}

export interface RecordedRequest {
  readonly method: string;
  readonly url: string;
  readonly path: string;
  readonly headers: Record<string, string>;
  readonly body: unknown;
}

export type Reply = { status: number; body?: unknown; headers?: Record<string, string> } | Error;
export type Handler = (request: RecordedRequest) => Reply;

export class FakeWb {
  readonly requests: RecordedRequest[] = [];
  readonly #routes = new Map<string, Handler[]>();
  readonly #fallback = new Map<string, Handler>();

  on(method: string, path: string, ...handlers: Handler[]): this {
    this.#routes.set(`${method} ${path}`, [...(this.#routes.get(`${method} ${path}`) ?? []), ...handlers]);
    return this;
  }

  always(method: string, path: string, handler: Handler): this {
    this.#fallback.set(`${method} ${path}`, handler);
    return this;
  }

  readonly fetch: FetchFn = async (input, init) => {
    const url = new URL(input);
    const request: RecordedRequest = {
      method: init.method ?? "GET",
      url: input,
      path: url.pathname,
      headers: Object.fromEntries(new Headers(init.headers)),
      body: typeof init.body === "string" ? (JSON.parse(init.body) as unknown) : null,
    };
    this.requests.push(request);
    const key = `${request.method} ${request.path}`;
    const handler = this.#routes.get(key)?.shift() ?? this.#fallback.get(key);
    if (handler === undefined) return new Response(JSON.stringify({ title: "not found" }), { status: 404 });
    const reply = handler(request);
    if (reply instanceof Error) throw reply;
    const body = reply.body === undefined ? null : typeof reply.body === "string" ? reply.body : JSON.stringify(reply.body);
    return new Response(body, { status: reply.status, headers: reply.headers ?? {} });
  };

  calls(method: string, path: string): RecordedRequest[] {
    return this.requests.filter((request) => request.method === method && request.path === path);
  }
}

export const reply =
  (status: number, body?: unknown, headers?: Record<string, string>): Handler =>
  () => ({ status, ...(body === undefined ? {} : { body }), ...(headers === undefined ? {} : { headers }) });

export class MemoryStockFiles implements StockFileRepository {
  readonly path = "memory://stocks.csv";
  snapshot: StockFileSnapshot | null;

  constructor(snapshot: StockFileSnapshot | null) {
    this.snapshot = snapshot;
  }

  async read(): Promise<StockFileSnapshot | null> {
    return this.snapshot;
  }
}

export class MemoryReports implements SyncReportRepository {
  readonly reports: SyncReport[] = [];

  async save(report: SyncReport): Promise<void> {
    this.reports.unshift(report);
  }

  async history(): Promise<readonly SyncReport[]> {
    return this.reports;
  }
}

export function captureLogs(): MemorySink {
  const sink = new MemorySink();
  Logger.configure([sink], "debug");
  return sink;
}

export function card(nmID: number, sizes: Array<[number, string[]]>) {
  return { nmID, vendorCode: `V-${nmID}`, sizes: sizes.map(([chrtID, skus]) => ({ chrtID, skus })) };
}
