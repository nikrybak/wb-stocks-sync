import type { NewOrder, StockUpdate } from "~/domain";

import {
  toNewOrders,
  toOrderStatuses,
  toStockAmounts,
  toStockItemErrors,
  toUpdateStocksRequest,
  WbApiError,
  type NewOrdersResponseDto,
  type OrderStatusesRequestDto,
  type OrderStatusesResponseDto,
  type SgtinRequestDto,
  type StockItemError,
  type StocksReadRequestDto,
  type StocksReadResponseDto,
  type WarehouseDto,
  type WbHttpClient,
} from ".";

const CONFLICT = 409;
export const STOCKS_READ_LIMIT = 1000;
export const ORDERS_STATUS_LIMIT = 1000;

export class WbMarketplaceApi {
  readonly #http: WbHttpClient;

  constructor(http: WbHttpClient) {
    this.#http = http;
  }

  async listWarehouses(): Promise<WarehouseDto[]> {
    const { body } = await this.#http.get<WarehouseDto[]>("/api/v3/warehouses");
    return body;
  }

  async listNewOrders(): Promise<NewOrder[]> {
    const { body } = await this.#http.get<NewOrdersResponseDto>("/api/v3/orders/new");
    return toNewOrders(body);
  }

  async attachSgtin(orderId: number, codes: readonly string[]): Promise<void> {
    const request: SgtinRequestDto = { sgtins: codes };
    await this.#http.put<unknown>(`/api/v3/orders/${orderId}/meta/sgtin`, request);
  }

  async orderStatuses(orderIds: readonly number[]): Promise<Map<number, string>> {
    const statuses = new Map<number, string>();
    for (let offset = 0; offset < orderIds.length; offset += ORDERS_STATUS_LIMIT) {
      const request: OrderStatusesRequestDto = { orders: orderIds.slice(offset, offset + ORDERS_STATUS_LIMIT) };
      const { body } = await this.#http.post<OrderStatusesResponseDto>("/api/v3/orders/status", request);
      for (const [orderId, status] of toOrderStatuses(body)) statuses.set(orderId, status);
    }
    return statuses;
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
