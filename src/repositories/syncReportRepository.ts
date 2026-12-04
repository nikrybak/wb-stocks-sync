import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { SyncReport } from "../domain/types.ts";

export interface SyncReportRepository {
  save(report: SyncReport): Promise<void>;
  history(): Promise<readonly SyncReport[]>;
}

export class FileSyncReportRepository implements SyncReportRepository {
  readonly #path: string;
  readonly #limit: number;

  constructor(path: string, limit = 50) {
    this.#path = path;
    this.#limit = limit;
  }

  async save(report: SyncReport): Promise<void> {
    const reports = [report, ...(await this.history())].slice(0, this.#limit);
    await mkdir(dirname(this.#path), { recursive: true });
    const temp = `${this.#path}.tmp`;
    await writeFile(temp, JSON.stringify(reports));
    await rename(temp, this.#path);
  }

  async history(): Promise<readonly SyncReport[]> {
    try {
      return JSON.parse(await readFile(this.#path, "utf8")) as SyncReport[];
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
  }
}
