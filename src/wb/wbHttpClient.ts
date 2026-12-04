import { Logger } from "~/logger";
import { systemClock, type Clock } from "~/shared";

import {
  canRetry,
  holdAfter,
  spend,
  type ApiErrorDto,
  type ApiGate,
  type AttemptOutcome,
  type RetryBudget,
  type RetryLimits,
} from ".";

export type FetchFn = (input: string, init: RequestInit) => Promise<Response>;
export type HttpMethod = "GET" | "POST" | "PUT";

export interface HttpResult<T> {
  readonly status: number;
  readonly body: T;
}

export type WbHttpClientOptions = {
  readonly baseUrl: string;
  readonly token: string;
  readonly timeoutMs: number;
  readonly limits: RetryLimits;
  readonly gate: ApiGate;
  readonly fetchFn?: FetchFn;
  readonly clock?: Clock;
};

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

type Attempt = {
  readonly outcome: AttemptOutcome;
  readonly body: unknown;
};

type RequestSpec = {
  readonly method: HttpMethod;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: unknown;
  readonly payload: string | undefined;
};

const SUCCESS_MIN = 200;
const SUCCESS_MAX = 299;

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

  async request<T>(
    method: HttpMethod,
    path: string,
    body?: unknown,
    accept: readonly number[] = [],
  ): Promise<HttpResult<T>> {
    const headers: Record<string, string> = { Authorization: this.#options.token, Accept: "application/json" };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const spec: RequestSpec = {
      method,
      url: `${this.#options.baseUrl}${path}`,
      headers,
      body: body ?? null,
      payload: body === undefined ? undefined : JSON.stringify(body),
    };

    let budget: RetryBudget = { failures: 0, rateLimitWaitedMs: 0 };
    for (let attempt = 0; ; attempt++) {
      const { outcome, body: answer, hold } = await this.#attemptThroughGate(spec, attempt, budget.failures);
      if (outcome.kind === "response" && (isSuccess(outcome.status) || accept.includes(outcome.status))) {
        return { status: outcome.status, body: answer as T };
      }
      if (!canRetry(hold, budget, this.#options.limits)) {
        if (outcome.kind === "network") throw new WbApiError(0, null, `Network error: ${outcome.reason}`);
        throw new WbApiError(outcome.status, answer);
      }
      budget = spend(budget, hold);
    }
  }

  async #attemptThroughGate(spec: RequestSpec, attempt: number, failures: number) {
    const { gate } = this.#options;
    const release = await gate.acquire();
    try {
      const result = await this.#attempt(spec, attempt);
      const hold = holdAfter(result.outcome, failures);
      if (hold !== null) {
        const until = gate.hold(hold.reason, hold.ms);
        this.#log.warn("wb.hold", {
          api: gate.name,
          method: spec.method,
          url: spec.url,
          attempt,
          reason: hold.reason,
          waitMs: hold.ms,
          until,
        });
      }
      return { ...result, hold };
    } finally {
      release();
    }
  }

  async #attempt(spec: RequestSpec, attempt: number): Promise<Attempt> {
    const { method, url, headers, body, payload } = spec;
    this.#log.info("wb.request", { method, url, attempt, headers, body });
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
      return { outcome: { kind: "network", reason }, body: null };
    }
    const answer = parseBody(await response.text());
    this.#log.info("wb.response", {
      method,
      url,
      attempt,
      status: response.status,
      durationMs: this.#clock.now() - started,
      headers: Object.fromEntries(response.headers),
      body: answer,
    });
    return { outcome: { kind: "response", status: response.status, headers: response.headers }, body: answer };
  }
}

function isSuccess(status: number): boolean {
  return status >= SUCCESS_MIN && status <= SUCCESS_MAX;
}

function parseBody(text: string): unknown {
  if (text === "") return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}
