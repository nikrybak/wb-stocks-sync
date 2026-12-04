import type { CardDto, CardsCursorDto, CardsListRequestDto, CardsListResponseDto, TrashListRequestDto } from "./dto.ts";
import type { WbHttpClient } from "./wbHttpClient.ts";

const CARDS_LIST = "/content/v2/get/cards/list";
const CARDS_TRASH = "/content/v2/get/cards/trash";
const PAGE_SIZE = 100;
const MAX_PAGES = 10_000;
const ALL_CARDS = -1;

export type CardsPosition = {
  readonly updatedAt: string;
  readonly nmID: number;
};

export type CardChanges = {
  readonly cards: readonly CardDto[];
  readonly position: CardsPosition | null;
};

export class WbContentApi {
  readonly #http: WbHttpClient;

  constructor(http: WbHttpClient) {
    this.#http = http;
  }

  async listCardsChangedSince(position: CardsPosition | null): Promise<CardChanges> {
    const cards: CardDto[] = [];
    let last = position;
    for (let page = 0; page < MAX_PAGES; page++) {
      const cursor: CardsCursorDto = { limit: PAGE_SIZE, ...(last ?? {}) };
      const request: CardsListRequestDto = { settings: { sort: { ascending: true }, cursor, filter: { withPhoto: ALL_CARDS } } };
      const { body } = await this.#http.post<CardsListResponseDto>(CARDS_LIST, request);
      cards.push(...body.cards);
      const { updatedAt, nmID } = body.cursor;
      const next = body.cards.length > 0 && updatedAt !== undefined && nmID !== undefined ? { updatedAt, nmID } : null;
      if (next !== null) last = next;
      if (body.cards.length < PAGE_SIZE || next === null) break;
    }
    return { cards, position: last };
  }

  async listTrashedCards(): Promise<CardDto[]> {
    const request: TrashListRequestDto = { settings: { cursor: { limit: PAGE_SIZE } } };
    const { body } = await this.#http.post<CardsListResponseDto>(CARDS_TRASH, request);
    return [...body.cards];
  }
}
