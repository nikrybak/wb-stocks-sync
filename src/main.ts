import { existsSync } from "node:fs";
import { App } from "./app.ts";
import { ConfigError, loadConfig } from "./config/config.ts";
import { ConsoleSink, DailyFileSink, Logger } from "./logger/logger.ts";

async function main(): Promise<number> {
  if (existsSync(".env")) process.loadEnvFile(".env");
  const config = loadConfig(process.env);
  const log = Logger.configure([new ConsoleSink(), new DailyFileSink(config.logDir)], config.logLevel);
  const dryRun = process.argv.includes("--dry-run");
  const app = new App(config, { dryRun });
  await app.preflight();

  if (dryRun || process.argv.includes("--once")) {
    const report = await app.sync.run();
    return report.status === "failed" ? 1 : 0;
  }

  await app.status.listen(config.statusPort);
  app.scheduler.start();
  const shutdown = async (signal: string) => {
    log.info("service.stopping", { signal });
    await app.scheduler.stop();
    await app.status.close();
    process.exit(0);
  };
  process.once("SIGINT", () => void shutdown("SIGINT"));
  process.once("SIGTERM", () => void shutdown("SIGTERM"));
  return -1;
}

main().then(
  (code) => {
    if (code >= 0) process.exitCode = code;
  },
  (error: unknown) => {
    const message = error instanceof ConfigError ? error.message : error instanceof Error ? error.stack : String(error);
    Logger.get().error("service.failed", { error: message });
    process.exitCode = 1;
  },
);
