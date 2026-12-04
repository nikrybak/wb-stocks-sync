import { unwatchFile, watchFile, type Stats } from "node:fs";

import { Logger } from "~/logger";

export type FileStat = Pick<Stats, "mtimeMs" | "size">;

export type StatListener = (current: FileStat, previous: FileStat) => void;

export interface StatWatch {
  watch(path: string, intervalMs: number, listener: StatListener): void;
  unwatch(path: string, listener: StatListener): void;
}

export const fsStatWatch: StatWatch = {
  watch: (path, interval, listener) => void watchFile(path, { interval }, listener),
  unwatch: (path, listener) => {
    unwatchFile(path, listener);
  },
};

export class FileChangeWatcher {
  readonly #path: string;
  readonly #onChange: () => void;
  readonly #intervalMs: number;
  readonly #stat: StatWatch;
  readonly #log = Logger.get();
  #listener: StatListener | undefined;

  constructor(path: string, onChange: () => void, intervalMs = 1000, stat: StatWatch = fsStatWatch) {
    this.#path = path;
    this.#onChange = onChange;
    this.#intervalMs = intervalMs;
    this.#stat = stat;
  }

  start(): void {
    if (this.#listener !== undefined) return;
    this.#listener = (current, previous) => {
      if (current.mtimeMs === previous.mtimeMs && current.size === previous.size) return;
      this.#log.info("watcher.file_changed", { path: this.#path, size: current.size, missing: current.mtimeMs === 0 });
      this.#onChange();
    };
    this.#stat.watch(this.#path, this.#intervalMs, this.#listener);
  }

  stop(): void {
    if (this.#listener === undefined) return;
    this.#stat.unwatch(this.#path, this.#listener);
    this.#listener = undefined;
  }
}
