export const SGTIN = "sgtin";
export const IN_ASSEMBLY = "confirm";
export const NEW_ORDER = "new";

const MARKING_CODE = /^01(\d{14})21/;
const GTIN_LENGTH = 14;

export type NewOrder = {
  readonly id: number;
  readonly article: string;
  readonly skus: readonly string[];
  readonly warehouseId: number;
  readonly requiredMeta: readonly string[];
};

export type MarkedOrder = {
  readonly orderId: number;
  readonly article: string;
  readonly code: string;
  readonly at: string;
};

export type MarkingState = {
  readonly marked: readonly MarkedOrder[];
  readonly tracked: readonly NewOrder[];
};

export type WaitingOrder = {
  readonly orderId: number;
  readonly article: string;
  readonly skus: readonly string[];
  readonly reason: string;
};

export type MarkingReport = {
  readonly checkedAt: string;
  readonly newOrders: number;
  readonly marked: readonly MarkedOrder[];
  readonly waiting: readonly WaitingOrder[];
  readonly codesLeft: number;
  readonly error: string | null;
};

export function gtinOf(code: string): string | null {
  return MARKING_CODE.exec(code)?.[1] ?? null;
}

export function codeFits(code: string, skus: readonly string[]): boolean {
  const gtin = gtinOf(code);
  return gtin !== null && skus.some((sku) => sku.padStart(GTIN_LENGTH, "0") === gtin);
}

export function needsMarking(order: NewOrder): boolean {
  return order.requiredMeta.includes(SGTIN);
}
