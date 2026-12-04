import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { Logger } from "~/logger";
import type { SyncReportRepository } from "~/repositories";
import type { GateState } from "~/wb";

import { renderStatusPage } from ".";

export type LimitsSource = () => readonly GateState[];

export class StatusServer {
  readonly #reports: SyncReportRepository;
  readonly #limits: LimitsSource;
  readonly #log = Logger.get();
  readonly #server: Server;

  constructor(reports: SyncReportRepository, limits: LimitsSource = () => []) {
    this.#reports = reports;
    this.#limits = limits;
    this.#server = createServer((request, response) => {
      this.#handle(request.method ?? "GET", request.url ?? "/")
        .then(({ status, type, body }) => {
          response.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store" });
          response.end(body);
        })
        .catch((error: unknown) => {
          this.#log.error("status.failed", { error: String(error) });
          response.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
          response.end("Internal error");
        });
    });
  }

  async listen(port: number, host = "0.0.0.0"): Promise<number> {
    await new Promise<void>((resolve, reject) => {
      this.#server.once("error", reject);
      this.#server.listen(port, host, () => {
        resolve();
      });
    });
    const actual = (this.#server.address() as AddressInfo).port;
    this.#log.info("status.listening", { url: `http://localhost:${actual}` });
    return actual;
  }

  async close(): Promise<void> {
    await new Promise<void>((resolve) =>
      this.#server.close(() => {
        resolve();
      }),
    );
  }

  async #handle(method: string, url: string): Promise<{ status: number; type: string; body: string }> {
    if (method !== "GET") return { status: 405, type: "text/plain; charset=utf-8", body: "Method not allowed" };
    const path = new URL(url, "http://localhost").pathname;
    if (path === "/health") return { status: 200, type: "application/json", body: '{"status":"ok"}' };
    const history = await this.#reports.history();
    const limits = this.#limits();
    if (path === "/api/status")
      return {
        status: 200,
        type: "application/json",
        body: JSON.stringify({ last: history[0] ?? null, limits, history }),
      };
    if (path === "/") return { status: 200, type: "text/html; charset=utf-8", body: renderStatusPage(history, limits) };
    return { status: 404, type: "text/plain; charset=utf-8", body: "Not found" };
  }
}
