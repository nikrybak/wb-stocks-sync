export interface CardsCursorDto {
  readonly limit: number;
  readonly updatedAt?: string;
  readonly nmID?: number;
}

export interface CardsListRequestDto {
  readonly settings: {
    readonly cursor: CardsCursorDto;
    readonly filter: { readonly withPhoto: number };
  };
}

export interface CardSizeDto {
  readonly chrtID: number;
  readonly techSize?: string;
  readonly skus?: readonly string[];
}

export interface CardDto {
  readonly nmID: number;
  readonly vendorCode?: string;
  readonly sizes?: readonly CardSizeDto[];
}

export interface CardsListResponseDto {
  readonly cards: readonly CardDto[];
  readonly cursor: {
    readonly updatedAt?: string;
    readonly nmID?: number;
    readonly total: number;
  };
}

export interface WarehouseDto {
  readonly id: number;
  readonly name: string;
  readonly officeId?: number;
  readonly isDeleting?: boolean;
}

export interface StockItemDto {
  readonly chrtId: number;
  readonly amount: number;
}

export interface UpdateStocksRequestDto {
  readonly stocks: readonly StockItemDto[];
}

export interface StockErrorDto {
  readonly code?: string;
  readonly message?: string;
  readonly data?: unknown;
}

export interface ApiErrorDto {
  readonly code?: string;
  readonly message?: string;
  readonly title?: string;
  readonly detail?: string;
}
