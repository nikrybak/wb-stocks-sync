import type { StockUpdate } from "../domain/types.ts";
import type { WarehouseDto } from "./dto.ts";
import { type StockItemError, toStockItemErrors, toUpdateStocksRequest } from "./mappers.ts";
import { WbApiError, type WbHttpClient } from "./wbHttpClient.ts";

const CONFLICT = 409;

export class WbMarketplaceApi {
  readonly #http: WbHttpClient;

  constructor(http: WbHttpClient) {
    this.#http = http;
  }

  async listWarehouses(): Promise<WarehouseDto[]> {
    const { body } = await this.#http.get<WarehouseDto[]>("/api/v3/warehouses");
    return body;
  }

  async updateStocks(warehouseId: number, updates: readonly StockUpdate[]): Promise<StockItemError[]> {
    const { status, body } = await this.#http.put<unknown>(
      `/api/v3/stocks/${warehouseId}`,
      toUpdateStocksRequest(updates),
      [CONFLICT],
    );
    if (status !== CONFLICT) return [];
    const errors = toStockItemErrors(body);
    if (errors.length === 0) throw new WbApiError(status, body);
    return errors;
  }
}
