import { ConfigError, loadConfig } from "./config.js";
import { openDatabase, SchemaTooNewError } from "./db/database.js";
import { buildApp } from "./app.js";

async function main(): Promise<void> {
  let config;
  try {
    config = loadConfig();
  } catch (err) {
    if (err instanceof ConfigError) {
      console.error(`[james] ${err.message}`);
      process.exit(78); // EX_CONFIG
    }
    throw err;
  }

  let db;
  try {
    db = openDatabase(config.dataDir);
  } catch (err) {
    if (err instanceof SchemaTooNewError) {
      console.error(`[james] ${err.message}`);
      process.exit(78);
    }
    throw err;
  }

  const james = await buildApp({ config, db });
  const log = james.app.log;
  log.info(
    {
      mode: config.mode,
      dataDir: config.dataDir,
      ai: james.assistant.status().available ? "available" : "unavailable",
      waitlist: config.waitlist.enabled,
      adapters: james.onboard?.adapters.map((a) => a.id) ?? ["simulator"],
    },
    "James starting",
  );
  if (config.mode === "demo") {
    // Problems are reported, not fatal: the site, demo and local signups keep working.
    for (const problem of config.cms.problems) log.warn({ area: "journal" }, problem);
    for (const problem of config.newsletter.problems) log.warn({ area: "newsletter" }, problem);
    log.info(
      {
        journal: config.cms.provider,
        newsletter: config.newsletter.provider,
        optIn: config.newsletter.mode,
        newsletterReady: config.newsletter.provider === "local" || config.newsletter.brevo !== null,
      },
      "Public content and newsletter",
    );
  }
  if (config.mode === "onboard" && james.onboard?.adapters.length === 0) {
    log.warn("Onboard mode with no data sources configured: readings will show as missing (James never substitutes simulated data).");
  }

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    log.info({ signal }, "Shutting down");
    const force = setTimeout(() => {
      log.error("Forced exit after shutdown timeout");
      process.exit(1);
    }, 10_000);
    force.unref();
    try {
      await james.close();
      db.close();
      clearTimeout(force);
      process.exit(0);
    } catch (err) {
      log.error({ err: err instanceof Error ? err.message : String(err) }, "Error during shutdown");
      process.exit(1);
    }
  };
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));

  await james.app.listen({ host: config.host, port: config.port });
}

main().catch((err) => {
  console.error("[james] fatal:", err instanceof Error ? err.message : err);
  process.exit(1);
});
