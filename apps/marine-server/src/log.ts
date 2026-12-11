import type { Logger } from "./adapters/common.js";

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40, silent: 100 } as const;
export type LogLevel = keyof typeof LEVELS;

/** One JSON line per event on stdout (journald). No request logging, no secrets. */
export function createLogger(level: LogLevel = "info"): Logger & { error(obj: object, msg?: string): void } {
  const min = LEVELS[level];
  const out = (lvl: LogLevel, obj: object, msg?: string) => {
    if (LEVELS[lvl] < min) return;
    process.stdout.write(JSON.stringify({ t: new Date().toISOString(), level: lvl, msg, ...obj }) + "\n");
  };
  return {
    info: (o, m) => out("info", o, m),
    warn: (o, m) => out("warn", o, m),
    error: (o, m) => out("error", o, m),
  };
}
