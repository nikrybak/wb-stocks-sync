export interface Clock {
  now(): number;
  sleep(ms: number): Promise<void>;
}

export const systemClock: Clock = {
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

export class IntervalRateLimiter {
  readonly #intervalMs: number;
  readonly #clock: Clock;
  #nextSlot = 0;

  constructor(intervalMs: number, clock: Clock = systemClock) {
    this.#intervalMs = intervalMs;
    this.#clock = clock;
  }

  async acquire(): Promise<void> {
    const now = this.#clock.now();
    const slot = Math.max(now, this.#nextSlot);
    this.#nextSlot = slot + this.#intervalMs;
    if (slot > now) await this.#clock.sleep(slot - now);
  }

  pause(ms: number): void {
    this.#nextSlot = Math.max(this.#nextSlot, this.#clock.now() + ms);
  }
}
