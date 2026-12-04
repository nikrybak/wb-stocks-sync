export type HoldReason = "quota_exhausted" | "rate_limited" | "server_error" | "network_error";

export const HOLD_REASONS: readonly HoldReason[] = ["quota_exhausted", "rate_limited", "server_error", "network_error"];

export const BACKOFF = { baseMs: 1000, maxMs: 30_000 } as const;

const TOO_MANY_REQUESTS = 429;
const SERVER_ERROR = 500;
const RETRY_HEADERS = ["x-ratelimit-retry", "retry-after", "x-ratelimit-reset"] as const;
const REMAINING_HEADER = "x-ratelimit-remaining";
const RESET_HEADER = "x-ratelimit-reset";
const RETRIABLE: ReadonlySet<HoldReason> = new Set(["rate_limited", "server_error", "network_error"]);

export type AttemptOutcome =
  | { readonly kind: "network"; readonly reason: string }
  | { readonly kind: "response"; readonly status: number; readonly headers: Headers };

export type Hold = {
  readonly reason: HoldReason;
  readonly ms: number;
};

export type RetryLimits = {
  readonly maxRetries: number;
  readonly rateLimitMaxWaitMs: number;
};

export type RetryBudget = {
  readonly failures: number;
  readonly rateLimitWaitedMs: number;
};

export function holdAfter(outcome: AttemptOutcome, failures: number): Hold | null {
  if (outcome.kind === "network") return { reason: "network_error", ms: backoff(failures) };
  const { status, headers } = outcome;
  if (status === TOO_MANY_REQUESTS)
    return { reason: "rate_limited", ms: headerMs(headers, RETRY_HEADERS) ?? backoff(failures) };
  if (status >= SERVER_ERROR) return { reason: "server_error", ms: backoff(failures) };
  if (headers.get(REMAINING_HEADER) !== "0") return null;
  const ms = headerMs(headers, [RESET_HEADER]);
  return ms === undefined ? null : { reason: "quota_exhausted", ms };
}

export function canRetry(hold: Hold | null, budget: RetryBudget, limits: RetryLimits): hold is Hold {
  if (hold === null || !RETRIABLE.has(hold.reason)) return false;
  if (hold.reason === "rate_limited") return budget.rateLimitWaitedMs + hold.ms <= limits.rateLimitMaxWaitMs;
  return budget.failures < limits.maxRetries;
}

export function spend(budget: RetryBudget, hold: Hold): RetryBudget {
  return hold.reason === "rate_limited"
    ? { ...budget, rateLimitWaitedMs: budget.rateLimitWaitedMs + hold.ms }
    : { ...budget, failures: budget.failures + 1 };
}

function backoff(failures: number): number {
  return Math.min(BACKOFF.baseMs * 2 ** failures, BACKOFF.maxMs);
}

function headerMs(headers: Headers, names: readonly string[]): number | undefined {
  for (const name of names) {
    const seconds = Number(headers.get(name) ?? Number.NaN);
    if (Number.isFinite(seconds) && seconds > 0) return seconds * 1000;
  }
  return undefined;
}
