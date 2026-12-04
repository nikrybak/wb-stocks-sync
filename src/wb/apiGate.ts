import { systemClock, type Clock } from "~/shared";

import { HOLD_REASONS, type HoldReason } from ".";

export type Release = () => void;

export type GateState = {
  readonly name: string;
  readonly intervalMs: number;
  readonly queued: number;
  readonly busy: boolean;
  readonly requests: number;
  readonly heldUntil: string | null;
  readonly holdReason: HoldReason | null;
  readonly holds: Readonly<Record<HoldReason, number>>;
};

export class ApiGate {
  readonly name: string;
  readonly #intervalMs: number;
  readonly #clock: Clock;
  readonly #holds = Object.fromEntries(HOLD_REASONS.map((reason) => [reason, 0])) as Record<HoldReason, number>;
  #queue: Promise<void> = Promise.resolve();
  #nextSlot = 0;
  #queued = 0;
  #busy = false;
  #requests = 0;
  #heldUntil = 0;
  #holdReason: HoldReason | null = null;

  constructor(name: string, intervalMs: number, clock: Clock = systemClock) {
    this.name = name;
    this.#intervalMs = intervalMs;
    this.#clock = clock;
  }

  async acquire(): Promise<Release> {
    const previous = this.#queue;
    let unlock: () => void = () => undefined;
    this.#queue = new Promise((resolve) => (unlock = resolve));
    this.#queued++;
    await previous;
    const wait = this.#nextSlot - this.#clock.now();
    if (wait > 0) await this.#clock.sleep(wait);
    this.#queued--;
    this.#busy = true;
    this.#requests++;
    return () => {
      this.#nextSlot = Math.max(this.#nextSlot, this.#clock.now() + this.#intervalMs);
      this.#busy = false;
      unlock();
    };
  }

  hold(reason: HoldReason, ms: number): string {
    const until = this.#clock.now() + ms;
    this.#holds[reason]++;
    this.#nextSlot = Math.max(this.#nextSlot, until);
    if (until >= this.#heldUntil) {
      this.#heldUntil = until;
      this.#holdReason = reason;
    }
    return new Date(until).toISOString();
  }

  state(): GateState {
    const held = this.#heldUntil > this.#clock.now();
    return {
      name: this.name,
      intervalMs: this.#intervalMs,
      queued: this.#queued,
      busy: this.#busy,
      requests: this.#requests,
      heldUntil: held ? new Date(this.#heldUntil).toISOString() : null,
      holdReason: held ? this.#holdReason : null,
      holds: { ...this.#holds },
    };
  }
}
