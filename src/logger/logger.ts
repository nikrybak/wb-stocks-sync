import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { LogLevelName } from "../config/config.ts";

const LEVELS: Readonly<Record<LogLevelName, number>> = { debug: 10, info: 20, warn: 30, error: 40 };
const SECRET_KEYS = new Set(["authorization", "token", "wb_token", "cookie", "set-cookie"]);
const MASK = "***";

export type LogFields = Readonly<Record<string, unknown>>;

export interface LogSink {
  write(line: string): void;
}

export class ConsoleSink implements LogSink {
  write(line: string): void {
    process.stdout.write(`${line}\n`);
  }
}

export class DailyFileSink implements LogSink {
  readonly #dir: string;
  readonly #now: () => Date;

  constructor(dir: string, now: () => Date = () => new Date()) {
    this.#dir = dir;
    this.#now = now;
    mkdirSync(dir, { recursive: true });
  }

  write(line: string): void {
    const day = this.#now().toISOString().slice(0, 10);
    appendFileSync(join(this.#dir, `service-${day}.log`), `${line}\n`);
  }
}

export class MemorySink implements LogSink {
  readonly lines: string[] = [];

  write(line: string): void {
    this.lines.push(line);
  }

  entries(): Record<string, unknown>[] {
    return this.lines.map((line) => JSON.parse(line) as Record<string, unknown>);
  }
}

export function redact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redact);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, SECRET_KEYS.has(key.toLowerCase()) ? MASK : redact(item)]),
  );
}

export class Logger {
  static #instance: Logger | undefined;

  readonly #sinks: readonly LogSink[];
  readonly #threshold: number;
  readonly #now: () => Date;

  private constructor(sinks: readonly LogSink[], level: LogLevelName, now: () => Date) {
    this.#sinks = sinks;
    this.#threshold = LEVELS[level];
    this.#now = now;
  }

  static configure(sinks: readonly LogSink[], level: LogLevelName = "info", now: () => Date = () => new Date()): Logger {
    Logger.#instance = new Logger(sinks, level, now);
    return Logger.#instance;
  }

  static get(): Logger {
    Logger.#instance ??= new Logger([new ConsoleSink()], "info", () => new Date());
    return Logger.#instance;
  }

  debug(message: string, fields: LogFields = {}): void {
    this.#log("debug", message, fields);
  }

  info(message: string, fields: LogFields = {}): void {
    this.#log("info", message, fields);
  }

  warn(message: string, fields: LogFields = {}): void {
    this.#log("warn", message, fields);
  }

  error(message: string, fields: LogFields = {}): void {
    this.#log("error", message, fields);
  }

  #log(level: LogLevelName, message: string, fields: LogFields): void {
    if (LEVELS[level] < this.#threshold) return;
    const line = JSON.stringify({ time: this.#now().toISOString(), level, message, ...(redact(fields) as LogFields) });
    for (const sink of this.#sinks) sink.write(line);
  }
}
