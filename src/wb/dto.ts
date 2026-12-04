export type CardsCursorDto = {
  readonly limit: number;
  readonly updatedAt?: string;
  readonly nmID?: number;
};

export type CardsListRequestDto = {
  readonly settings: {
    readonly sort: { readonly ascending: boolean };
    readonly cursor: CardsCursorDto;
    readonly filter: { readonly withPhoto: number };
  };
};

export type TrashListRequestDto = {
  readonly settings: {
    readonly cursor: { readonly limit: number };
  };
};

export type CardSizeDto = {
  readonly chrtID: number;
  readonly techSize?: string;
  readonly skus?: readonly string[];
};

export type CardDto = {
  readonly nmID: number;
  readonly vendorCode?: string;
  readonly sizes?: readonly CardSizeDto[];
};

export type CardsListResponseDto = {
  readonly cards: readonly CardDto[];
  readonly cursor: {
    readonly updatedAt?: string;
    readonly nmID?: number;
    readonly total: number;
  };
};

export type WarehouseDto = {
  readonly id: number;
  readonly name: string;
  readonly officeId?: number;
  readonly isDeleting?: boolean;
};

export type StockItemDto = {
  readonly chrtId: number;
  readonly amount: number;
};

export type UpdateStocksRequestDto = {
  readonly stocks: readonly StockItemDto[];
};

export type StocksReadRequestDto = {
  readonly chrtIds: readonly number[];
};

export type StocksReadResponseDto = {
  readonly stocks?: readonly StockItemDto[];
};

export type OrderDto = {
  readonly id: number;
  readonly article?: string;
  readonly skus?: readonly string[];
  readonly warehouseId: number;
  readonly requiredMeta?: readonly string[];
};

export type NewOrdersResponseDto = {
  readonly orders?: readonly OrderDto[];
};

export type OrderStatusesRequestDto = {
  readonly orders: readonly number[];
};

export type OrderStatusDto = {
  readonly id: number;
  readonly supplierStatus?: string;
};

export type OrderStatusesResponseDto = {
  readonly orders?: readonly OrderStatusDto[];
};

export type SgtinRequestDto = {
  readonly sgtins: readonly string[];
};

export type StockErrorDto = {
  readonly code?: string;
  readonly message?: string;
  readonly data?: unknown;
};

export type ApiErrorDto = {
  readonly code?: string;
  readonly message?: string;
  readonly title?: string;
  readonly detail?: string;
};
