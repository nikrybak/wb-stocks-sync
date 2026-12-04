import type { CardDto, CardsCursorDto, CardsListRequestDto, CardsListResponseDto } from "./dto.ts";
import type { WbHttpClient } from "./wbHttpClient.ts";

const PAGE_SIZE = 100;
const MAX_PAGES = 10_000;

export class WbContentApi {
  readonly #http: WbHttpClient;

  constructor(http: WbHttpClient) {
    this.#http = http;
  }

  async listAllCards(): Promise<CardDto[]> {
    const cards = new Map<number, CardDto>();
    let cursor: CardsCursorDto = { limit: PAGE_SIZE };
    for (let page = 0; page < MAX_PAGES; page++) {
      const request: CardsListRequestDto = { settings: { cursor, filter: { withPhoto: -1 } } };
      const { body } = await this.#http.post<CardsListResponseDto>("/content/v2/get/cards/list", request);
      for (const card of body.cards) cards.set(card.nmID, card);
      const next = body.cursor;
      if (body.cards.length < PAGE_SIZE || next.updatedAt === undefined || next.nmID === undefined) break;
      cursor = { limit: PAGE_SIZE, updatedAt: next.updatedAt, nmID: next.nmID };
    }
    return [...cards.values()];
  }
}
