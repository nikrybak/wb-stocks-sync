import type { WbHttpClient } from "./wbHttpClient.ts";

export interface SellerInfoDto {
  readonly name: string;
  readonly sid: string;
}

export class WbCommonApi {
  readonly #http: WbHttpClient;

  constructor(http: WbHttpClient) {
    this.#http = http;
  }

  async sellerInfo(): Promise<SellerInfoDto> {
    const { body } = await this.#http.get<SellerInfoDto>("/api/v1/seller-info");
    return body;
  }
}
