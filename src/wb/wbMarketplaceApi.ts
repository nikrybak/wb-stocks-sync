import type { StockUpdate } from "~/domain";

import {
  toStockAmounts,
  toStockItemErrors,
  toUpdateStocksRequest,
  WbApiError,
  type StockItemError,
  type StocksReadRequestDto,
  type StocksReadResponseDto,
  type WarehouseDto,
  type WbHttpClient,
} from ".";

const CONFLICT = 409;
export const STOCKS_READ_LIMIT = 1000;

export class WbMarketplaceApi {
  readonly #http: WbHttpClient;

  constructor(http: WbHttpClient) {
    this.#http = http;
  }

  async listWarehouses(): Promise<WarehouseDto[]> {
    const { body } = await this.#http.get<WarehouseDto[]>("/api/v3/warehouses");
    return body;
  }

  async getStocks(warehouseId: number, chrtIds: readonly number[]): Promise<Map<number, number>> {
    const amounts = new Map<number, number>();
    for (let offset = 0; offset < chrtIds.length; offset += STOCKS_READ_LIMIT) {
      const request: StocksReadRequestDto = { chrtIds: chrtIds.slice(offset, offset + STOCKS_READ_LIMIT) };
      const { body } = await this.#http.post<StocksReadResponseDto>(`/api/v3/stocks/${warehouseId}`, request);
      for (const [chrtId, amount] of toStockAmounts(body)) amounts.set(chrtId, amount);
    }
    return amounts;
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
