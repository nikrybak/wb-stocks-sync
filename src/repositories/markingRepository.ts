import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

import type { MarkingState } from "~/domain";

export interface MarkingCodeSource {
  codes(): Promise<string[]>;
}

export interface MarkingLedger {
  load(): Promise<MarkingState>;
  save(state: MarkingState): Promise<void>;
}

const EMPTY_STATE: MarkingState = { marked: [], tracked: [] };

export class FileMarkingCodeSource implements MarkingCodeSource {
  readonly path: string;

  constructor(path: string) {
    this.path = path;
  }

  async codes(): Promise<string[]> {
    try {
      const content = await readFile(this.path, "utf8");
      return content
        .replace(/^\uFEFF/, "")
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line !== "");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
  }
}

export class FileMarkingLedger implements MarkingLedger {
  readonly #path: string;

  constructor(path: string) {
    this.#path = path;
  }

  async load(): Promise<MarkingState> {
    try {
      return { ...EMPTY_STATE, ...(JSON.parse(await readFile(this.#path, "utf8")) as Partial<MarkingState>) };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return EMPTY_STATE;
      throw error;
    }
  }

  async save(state: MarkingState): Promise<void> {
    await mkdir(dirname(this.#path), { recursive: true });
    const temp = `${this.#path}.tmp`;
    await writeFile(temp, JSON.stringify(state, null, 2));
    await rename(temp, this.#path);
  }
}
