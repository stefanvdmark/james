import { createJamesServer, VERSION } from "./app.js";
import { ConfigError, isLoopback, loadConfig } from "./config.js";
import { runCli } from "./cli.js";
import { createLogger, type LogLevel } from "./log.js";

async function main(): Promise<void> {
  const cmd = process.argv[2];
  if (cmd) process.exit(await runCli(cmd));

  const log = createLogger((process.env.JAMES_LOG_LEVEL as LogLevel) ?? "info");
  let loaded;
  try {
    loaded = loadConfig();
  } catch (err) {
    if (err instanceof ConfigError) {
      log.error({}, err.message);
      process.exit(78); // EX_CONFIG
    }
    throw err;
  }
  for (const w of loaded.warnings) log.warn({ area: "config" }, w);

  const james = createJamesServer({ ...loaded, log });
  const { host, port } = loaded.config.server;
  james.server.listen(port, host, () => {
    log.info(
      {
        version: VERSION,
        listen: `${host}:${port}`,
        loopbackOnly: isLoopback(host),
        auth: loaded.config.auth.mode,
        signalk: james.signalk ? "enabled" : "disabled",
        homeassistant: james.homeassistant ? "enabled" : "disabled",
        vnc: james.vnc ? "enabled" : "disabled",
        demo: loaded.config.demo.enabled,
      },
      "James marine interface started",
    );
  });
  james.server.on("error", (err: NodeJS.ErrnoException) => {
    log.error({ code: err.code }, err.code === "EADDRINUSE" ? `Port ${port} is already in use.` : err.message);
    process.exit(1);
  });

  let stopping = false;
  const shutdown = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    log.info({ signal }, "Shutting down");
    setTimeout(() => process.exit(1), 8000).unref();
    await james.close();
    process.exit(0);
  };
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

main().catch((err) => {
  process.stderr.write(`[james] fatal: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
