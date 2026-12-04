import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import type { MarkingReport } from "~/domain";
import { Logger } from "~/logger";
import type { SyncReportRepository } from "~/repositories";
import type { GateState } from "~/wb";

import { renderStatusPage } from ".";

export type LimitsSource = () => readonly GateState[];
export type MarkingSource = () => MarkingReport | null;

const PORT_ATTEMPTS = 50;
const MAX_PORT = 65_535;
const ANY_FREE_PORT = 0;
const FREE_PORT_ATTEMPTS = 5;
const BROWSER_BLOCKED_PORTS = new Set([
  1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080,
]);
const BUSY = new Set(["EADDRINUSE", "EACCES"]);

export class StatusServer {
  readonly #reports: SyncReportRepository;
  readonly #limits: LimitsSource;
  readonly #marking: MarkingSource;
  readonly #log = Logger.get();
  readonly #server: Server;

  constructor(reports: SyncReportRepository, limits: LimitsSource = () => [], marking: MarkingSource = () => null) {
    this.#reports = reports;
    this.#limits = limits;
    this.#marking = marking;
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
    const neighbours =
      port === ANY_FREE_PORT
        ? []
        : Array.from({ length: PORT_ATTEMPTS }, (_, index) => port + index).filter(
            (candidate) => candidate <= MAX_PORT,
          );
    const candidates = [...neighbours, ...Array.from({ length: FREE_PORT_ATTEMPTS }, () => ANY_FREE_PORT)];
    for (let index = 0; ; index++) {
      const candidate = candidates[index] ?? ANY_FREE_PORT;
      const last = index >= candidates.length - 1;
      try {
        const bound = await this.#bind(candidate, host);
        if (!BROWSER_BLOCKED_PORTS.has(bound) || last) {
          this.#log.info("status.listening", { url: `http://localhost:${bound}` });
          return bound;
        }
        await this.close();
        this.#log.warn("status.port_blocked_by_browsers", { port: bound });
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code ?? "";
        if (!BUSY.has(code) || last) {
          throw new Error(
            `Status page cannot listen on ${host}:${candidate} (${code}). Set STATUS_PORT to a free port`,
            { cause: error },
          );
        }
        this.#log.warn("status.port_busy", { port: candidate, code });
      }
    }
  }

  #bind(port: number, host: string): Promise<number> {
    return new Promise((resolve, reject) => {
      const done = (error?: Error) => {
        this.#server.off("error", done).off("listening", done);
        if (error === undefined) resolve((this.#server.address() as AddressInfo).port);
        else reject(error);
      };
      this.#server.once("error", done).once("listening", done);
      this.#server.listen(port, host);
    });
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
    const marking = this.#marking();
    if (path === "/api/status")
      return {
        status: 200,
        type: "application/json",
        body: JSON.stringify({ last: history[0] ?? null, limits, marking, history }),
      };
    if (path === "/")
      return { status: 200, type: "text/html; charset=utf-8", body: renderStatusPage(history, limits, marking) };
    return { status: 404, type: "text/plain; charset=utf-8", body: "Not found" };
  }
}
