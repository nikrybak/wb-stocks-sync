import { Logger } from "~/logger";

export interface Timers {
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  now(): number;
}

export const systemTimers: Timers = {
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  clearTimeout: (handle) => {
    clearTimeout(handle as NodeJS.Timeout);
  },
  now: () => Date.now(),
};

export class Scheduler {
  readonly #task: () => Promise<unknown>;
  readonly #intervalMs: number;
  readonly #timers: Timers;
  readonly #log = Logger.get();
  #handle: unknown;
  #running: Promise<void> | undefined;
  #stopped = true;
  #rerun = false;

  constructor(task: () => Promise<unknown>, intervalMs: number, timers: Timers = systemTimers) {
    this.#task = task;
    this.#intervalMs = intervalMs;
    this.#timers = timers;
  }

  start(): void {
    if (!this.#stopped) return;
    this.#stopped = false;
    this.#tick();
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    this.#timers.clearTimeout(this.#handle);
    await this.#running;
  }

  trigger(): void {
    if (this.#stopped) return;
    if (this.#running !== undefined) {
      this.#rerun = true;
      return;
    }
    this.#timers.clearTimeout(this.#handle);
    this.#tick();
  }

  #tick(): void {
    const startedAt = this.#timers.now();
    this.#rerun = false;
    this.#running = this.#task()
      .then(
        () => undefined,
        (error: unknown) => {
          this.#log.error("scheduler.task_failed", { error: String(error) });
        },
      )
      .finally(() => {
        this.#running = undefined;
        if (this.#stopped) return;
        const delay = this.#rerun ? 0 : Math.max(0, startedAt + this.#intervalMs - this.#timers.now());
        this.#handle = this.#timers.setTimeout(() => {
          this.#tick();
        }, delay);
      });
  }
}
