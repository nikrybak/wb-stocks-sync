import type { StockUpdate } from "../domain/types.ts";
import type { CardDto, StockErrorDto, UpdateStocksRequestDto } from "./dto.ts";

export interface CatalogSize {
  readonly chrtId: number;
  readonly barcodes: readonly string[];
}

export interface StockItemError {
  readonly chrtId: number;
  readonly code: string;
  readonly message: string;
}

export function toCatalogSizes(cards: readonly CardDto[]): CatalogSize[] {
  return cards.flatMap((card) =>
    (card.sizes ?? []).map((size) => ({ chrtId: size.chrtID, barcodes: [...(size.skus ?? [])] })),
  );
}

export function toUpdateStocksRequest(updates: readonly StockUpdate[]): UpdateStocksRequestDto {
  return { stocks: updates.map(({ chrtId, amount }) => ({ chrtId, amount })) };
}

export function toStockItemErrors(body: unknown): StockItemError[] {
  const errors: readonly StockErrorDto[] = Array.isArray(body) ? body : isRecord(body) ? [body] : [];
  return errors.flatMap((error) => {
    const code = error.code ?? "UnknownError";
    const message = error.message ?? "";
    const items = Array.isArray(error.data) ? error.data : [error.data];
    return items.flatMap((item) => {
      const chrtId = isRecord(item) ? Number(item["chrtId"]) : Number.NaN;
      return Number.isInteger(chrtId) ? [{ chrtId, code, message }] : [];
    });
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
