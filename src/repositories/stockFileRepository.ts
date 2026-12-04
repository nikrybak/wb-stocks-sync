import { readFile, stat } from "node:fs/promises";
import type { StockFileSnapshot } from "../domain/types.ts";

export interface StockFileRepository {
  readonly path: string;
  read(): Promise<StockFileSnapshot | null>;
}

export class FsStockFileRepository implements StockFileRepository {
  readonly path: string;

  constructor(path: string) {
    this.path = path;
  }

  async read(): Promise<StockFileSnapshot | null> {
    try {
      const info = await stat(this.path);
      const content = await readFile(this.path, "utf8");
      return { content, modifiedAt: info.mtime };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }
}
