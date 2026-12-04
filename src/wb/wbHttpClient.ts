import { Logger } from "../logger/logger.ts";
import type { ApiErrorDto } from "./dto.ts";
import { type Clock, IntervalRateLimiter, systemClock } from "./rateLimiter.ts";

export type FetchFn = (input: string, init: RequestInit) => Promise<Response>;
export type HttpMethod = "GET" | "POST" | "PUT";

export interface HttpResult<T> {
  readonly status: number;
  readonly body: T;
}

export interface WbHttpClientOptions {
  readonly baseUrl: string;
  readonly token: string;
  readonly timeoutMs: number;
  readonly maxRetries: number;
  readonly limiter: IntervalRateLimiter;
  readonly fetchFn?: FetchFn;
  readonly clock?: Clock;
}

export class WbApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly body: unknown;

  constructor(status: number, body: unknown, message?: string) {
    const dto = (typeof body === "object" && body !== null ? body : {}) as ApiErrorDto;
    super(message ?? dto.message ?? dto.detail ?? dto.title ?? `HTTP ${status}`);
    this.name = "WbApiError";
    this.status = status;
    this.code = dto.code !== undefined && dto.code !== "" ? dto.code : `HTTP_${status}`;
    this.body = body;
  }
}

const BASE_BACKOFF_MS = 1000;
const MAX_BACKOFF_MS = 30_000;

export class WbHttpClient {
  readonly #options: WbHttpClientOptions;
  readonly #fetch: FetchFn;
  readonly #clock: Clock;
  readonly #log = Logger.get();

  constructor(options: WbHttpClientOptions) {
    this.#options = options;
    this.#fetch = options.fetchFn ?? ((input, init) => fetch(input, init));
    this.#clock = options.clock ?? systemClock;
  }

  get<T>(path: string): Promise<HttpResult<T>> {
    return this.request<T>("GET", path);
  }

  post<T>(path: string, body: unknown, accept: readonly number[] = []): Promise<HttpResult<T>> {
    return this.request<T>("POST", path, body, accept);
  }

  put<T>(path: string, body: unknown, accept: readonly number[] = []): Promise<HttpResult<T>> {
    return this.request<T>("PUT", path, body, accept);
  }

  async request<T>(method: HttpMethod, path: string, body?: unknown, accept: readonly number[] = []): Promise<HttpResult<T>> {
    const url = `${this.#options.baseUrl}${path}`;
    const headers: Record<string, string> = { Authorization: this.#options.token, Accept: "application/json" };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const payload = body === undefined ? undefined : JSON.stringify(body);

    for (let attempt = 0; ; attempt++) {
      await this.#options.limiter.acquire();
      this.#log.info("wb.request", { method, url, attempt, headers, body: body ?? null });
      const started = this.#clock.now();
      let response: Response;
      try {
        response = await this.#fetch(url, {
          method,
          headers,
          ...(payload === undefined ? {} : { body: payload }),
          signal: AbortSignal.timeout(this.#options.timeoutMs),
        });
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        this.#log.warn("wb.network_error", { method, url, attempt, reason, durationMs: this.#clock.now() - started });
        if (attempt >= this.#options.maxRetries) throw new WbApiError(0, null, `Network error: ${reason}`);
        await this.#clock.sleep(this.#backoff(attempt));
        continue;
      }

      const text = await response.text();
      const parsed = parseBody(text);
      this.#log.info("wb.response", {
        method,
        url,
        attempt,
        status: response.status,
        durationMs: this.#clock.now() - started,
        headers: Object.fromEntries(response.headers),
        body: parsed,
      });

      if (response.ok || accept.includes(response.status)) return { status: response.status, body: parsed as T };

      const retriable = response.status === 429 || response.status >= 500;
      if (!retriable || attempt >= this.#options.maxRetries) throw new WbApiError(response.status, parsed);

      const waitMs = response.status === 429 ? this.#retryAfter(response.headers, attempt) : this.#backoff(attempt);
      this.#options.limiter.pause(waitMs);
      this.#log.warn("wb.retry", { method, url, attempt, status: response.status, waitMs });
    }
  }

  #retryAfter(headers: Headers, attempt: number): number {
    const seconds = Number(headers.get("x-ratelimit-retry") ?? headers.get("retry-after"));
    return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : this.#backoff(attempt);
  }

  #backoff(attempt: number): number {
    return Math.min(BASE_BACKOFF_MS * 2 ** attempt, MAX_BACKOFF_MS);
  }
}

function parseBody(text: string): unknown {
  if (text === "") return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}
