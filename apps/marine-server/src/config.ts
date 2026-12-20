import fs from "node:fs";
import path from "node:path";
import { ConfigSchema, SecretsSchema, resolveMapping, type Config, type ResolvedMapping, type Secrets } from "@james/marine/schema";

export class ConfigError extends Error {}

export interface LoadedConfig {
  config: Config;
  secrets: Secrets;
  mapping: ResolvedMapping;
  configFile: string;
  secretsFile: string;
  dataDir: string;
  staticDir: string;
  warnings: string[];
}

const LOOPBACK = new Set(["127.0.0.1", "::1", "localhost"]);
export const isLoopback = (host: string) => LOOPBACK.has(host);

function readJsonFile(file: string, what: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (err) {
    const e = err as NodeJS.ErrnoException;
    if (e.code === "ENOENT") throw new ConfigError(`${what} not found: ${file}`);
    throw new ConfigError(`${what} is not valid JSON (${file}): ${e.message.split("\n")[0]}`);
  }
}

const issues = (e: { issues: { path: PropertyKey[]; message: string }[] }) => e.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ");

/**
 * Configuration lives in files, not in the code or the browser bundle:
 *   JAMES_CONFIG   james.config.json (deployment: vessel, upstream URLs, apps, probes, mapping)
 *   JAMES_SECRETS  secrets.json, mode 0600 (password hash, Signal K and Home Assistant tokens)
 *   JAMES_DATA_DIR state written by James (vessel mode, layouts)
 * JAMES_HOST / JAMES_PORT override server.host / server.port.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env, baseDir = process.cwd()): LoadedConfig {
  const warnings: string[] = [];
  const configFile = path.resolve(baseDir, env.JAMES_CONFIG ?? "config/james.config.json");
  const parsed = ConfigSchema.safeParse(readJsonFile(configFile, "Configuration file"));
  if (!parsed.success) throw new ConfigError(`Invalid configuration (${configFile}): ${issues(parsed.error)}`);
  const config = parsed.data;
  if (env.JAMES_HOST) config.server.host = env.JAMES_HOST;
  if (env.JAMES_PORT) {
    const p = Number(env.JAMES_PORT);
    if (!Number.isInteger(p) || p < 1 || p > 65535) throw new ConfigError("JAMES_PORT must be a port number.");
    config.server.port = p;
  }

  const secretsFile = path.resolve(baseDir, env.JAMES_SECRETS ?? path.join(path.dirname(configFile), "secrets.json"));
  let secrets: Secrets = {};
  if (fs.existsSync(secretsFile)) {
    const st = fs.statSync(secretsFile);
    if ((st.mode & 0o077) !== 0) warnings.push(`Secrets file ${secretsFile} is readable by other users; run: chmod 600 ${secretsFile}`);
    const s = SecretsSchema.safeParse(readJsonFile(secretsFile, "Secrets file"));
    if (!s.success) throw new ConfigError(`Invalid secrets file: ${issues(s.error)}`);
    secrets = s.data;
  }

  if (config.auth.mode === "password" && !secrets.passwordHash) {
    throw new ConfigError(`auth.mode is "password" but no passwordHash is set in ${secretsFile}. Run: node server.mjs hash-password`);
  }
  if (config.auth.mode === "none" && !isLoopback(config.server.host)) {
    throw new ConfigError('auth.mode "none" is only allowed when server.host is a loopback address. Use a password for LAN access.');
  }
  if (config.auth.mode === "none") warnings.push('auth.mode is "none": anyone who can reach this port (including through Tailscale Serve) can use James.');

  let mappingRaw = config.mapping;
  if (typeof mappingRaw === "string") mappingRaw = readJsonFile(path.resolve(path.dirname(configFile), mappingRaw), "Mapping file");
  let mapping: ResolvedMapping;
  try {
    mapping = resolveMapping(mappingRaw ?? {});
  } catch (err) {
    throw new ConfigError(`Invalid mapping: ${(err as Error).message}`);
  }
  if (config.notifications.homeassistant.enabled && !secrets.homeassistantNotifyToken && !secrets.homeassistantToken) {
    warnings.push("Home Assistant notifications are enabled but no Home Assistant token is set: pushes will be skipped.");
  }
  if (config.heartbeat.enabled && config.heartbeat.url && !secrets.heartbeatToken) {
    warnings.push("The heartbeat is enabled but no heartbeatToken is set (set-heartbeat-token): nothing will be sent.");
  }
  if (config.homeassistant.enabled && mapping.homeassistant.size && !secrets.homeassistantToken) {
    warnings.push("Home Assistant metrics are mapped but no homeassistantToken is set: they will show as not connected.");
  }

  const here = path.dirname(new URL(import.meta.url).pathname);
  const staticDir = path.resolve(env.JAMES_STATIC_DIR ?? path.join(here, "public"));
  const dataDir = path.resolve(baseDir, env.JAMES_DATA_DIR ?? "data");
  return { config, secrets, mapping, configFile, secretsFile, dataDir, staticDir, warnings };
}
