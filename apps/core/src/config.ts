import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { parseNewsletterConfig, type NewsletterConfig } from "./newsletter/config.js";

const bool = (def: boolean) =>
  z
    .enum(["true", "false", "1", "0", "yes", "no", ""])
    .optional()
    .transform((v) => (v === undefined || v === "" ? def : v === "true" || v === "1" || v === "yes"));

const int = (def: number, min: number, max: number) =>
  z
    .string()
    .optional()
    .transform((v, ctx) => {
      if (v === undefined || v.trim() === "") return def;
      const n = Number(v);
      if (!Number.isInteger(n) || n < min || n > max) {
        ctx.addIssue({ code: "custom", message: `must be an integer between ${min} and ${max}` });
        return z.NEVER;
      }
      return n;
    });

const optionalString = z
  .string()
  .optional()
  .transform((v) => (v === undefined || v.trim() === "" ? null : v.trim()));

const optionalUrl = (protocols: string[]) =>
  optionalString.refine(
    (v) => {
      if (v === null) return true;
      try {
        return protocols.includes(new URL(v).protocol);
      } catch {
        return false;
      }
    },
    { message: `must be a URL using ${protocols.join(" or ")}` },
  );

const EnvSchema = z.object({
  JAMES_MODE: z.enum(["demo", "onboard"]).default("demo"),
  JAMES_HOST: z.string().default("0.0.0.0"),
  JAMES_PORT: int(8080, 1, 65535),
  JAMES_DATA_DIR: z.string().default("./data"),
  JAMES_FIXTURES_DIR: optionalString,
  JAMES_STATIC_DIR: optionalString,
  JAMES_LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  JAMES_PUBLIC_ORIGIN: optionalUrl(["https:", "http:"]),
  JAMES_ALLOWED_ORIGINS: optionalString,
  JAMES_TRUST_PROXY: optionalString,
  JAMES_COOKIE_SECURE: z.enum(["auto", "true", "false"]).default("auto"),

  // History and events
  JAMES_HISTORY_SAMPLE_SEC: int(30, 5, 600),
  JAMES_HISTORY_RETENTION_MIN: int(0, 0, 60 * 24 * 7),
  JAMES_EVENT_RETENTION_COUNT: int(0, 0, 100_000),
  JAMES_EVENT_RETENTION_DAYS: int(30, 1, 3650),

  // Demo
  JAMES_DEMO_MAX_SESSIONS: int(200, 1, 10_000),
  JAMES_DEMO_IDLE_MINUTES: int(30, 1, 24 * 60),
  JAMES_DEMO_MAX_AGE_HOURS: int(4, 1, 72),
  JAMES_DEMO_SESSIONS_PER_IP_PER_HOUR: int(30, 1, 10_000),
  JAMES_DEMO_STALE_AFTER_SEC: int(45, 5, 3600),
  JAMES_DEMO_TICK_MS: int(1000, 100, 10_000),

  // Waiting list
  JAMES_WAITLIST_ENABLED: bool(true),
  JAMES_WAITLIST_IP_LIMIT: int(5, 1, 1000),
  JAMES_WAITLIST_IP_WINDOW_MIN: int(15, 1, 24 * 60),
  JAMES_WAITLIST_GLOBAL_HOURLY: int(300, 1, 100_000),

  // Assistant
  JAMES_AI_ENABLED: bool(true),
  JAMES_AI_PROVIDER: z.enum(["anthropic", "none"]).default("anthropic"),
  ANTHROPIC_API_KEY: optionalString,
  JAMES_AI_BASE_URL: optionalUrl(["https:", "http:"]),
  JAMES_AI_MODEL: z.string().default("claude-opus-5-5"),
  JAMES_AI_EFFORT: z.enum(["low", "medium", "high"]).default("low"),
  JAMES_AI_FALLBACKS: z.enum(["default", "off"]).default("default"),
  JAMES_AI_TIMEOUT_MS: int(25_000, 1000, 120_000),
  JAMES_AI_MAX_OUTPUT_TOKENS: int(2000, 200, 8000),
  JAMES_AI_MAX_CONTEXT_CHARS: int(16_000, 2000, 60_000),
  JAMES_AI_MAX_HISTORY_TURNS: int(4, 0, 10),
  JAMES_AI_SESSION_LIMIT_PER_HOUR: int(12, 1, 1000),
  JAMES_AI_IP_LIMIT_PER_HOUR: int(30, 1, 10_000),
  JAMES_AI_DAILY_CAP: int(300, 0, 1_000_000),
  JAMES_AI_MAX_CONCURRENCY: int(3, 1, 50),

  // Onboard
  JAMES_ONBOARD_PASSWORD_HASH: optionalString,
  JAMES_ONBOARD_SESSION_HOURS: int(24 * 7, 1, 24 * 90),
  JAMES_VESSEL_PROFILE_FILE: optionalString,
  JAMES_MAPPING_FILE: optionalString,
  JAMES_SIGNALK_URL: optionalUrl(["http:", "https:"]),
  JAMES_SIGNALK_TOKEN: optionalString,
  JAMES_HA_URL: optionalUrl(["http:", "https:"]),
  JAMES_HA_TOKEN: optionalString,
  JAMES_OPENCPN_URL: optionalUrl(["http:", "https:"]),
  JAMES_OPERATOR_NAME: optionalString,
  JAMES_CONTACT_EMAIL: optionalString,

  // Public content (demo/public mode only): story + roadmap files, journal CMS
  JAMES_CONTENT_DIR: optionalString,
  JAMES_CMS_PROVIDER: z.enum(["none", "ghost"]).default("none"),
  JAMES_CMS_URL: optionalString,
  JAMES_CMS_CONTENT_API_KEY: optionalString,
  JAMES_CMS_SITE_TAG: z.string().default("hash-site-james"),
  JAMES_CMS_MEDIA_ORIGINS: optionalString,
  JAMES_CMS_TIMEOUT_MS: int(4000, 500, 30_000),
  JAMES_CMS_CACHE_TTL_SEC: int(60, 5, 3600),
  JAMES_CMS_STALE_MAX_HOURS: int(24, 0, 24 * 30),

  // Newsletter / waiting-list sync (validated separately: problems are reported, never fatal)
  NEWSLETTER_PROVIDER: optionalString,
  BREVO_API_KEY: optionalString,
  BREVO_LIST_ID: optionalString,
  BREVO_OPT_IN_MODE: optionalString,
  BREVO_DOI_TEMPLATE_ID: optionalString,
  BREVO_DOI_REDIRECT_URL: optionalString,
  BREVO_ATTRIBUTE_MAP: optionalString,
  BREVO_API_BASE_URL: optionalString,
  BREVO_TIMEOUT_MS: int(10_000, 1000, 60_000),
  BREVO_MAX_ATTEMPTS: int(8, 1, 50),
});

export type Env = z.infer<typeof EnvSchema>;

export interface Config {
  mode: "demo" | "onboard";
  host: string;
  port: number;
  dataDir: string;
  fixturesDir: string;
  staticDir: string | null;
  logLevel: Env["JAMES_LOG_LEVEL"];
  publicOrigin: string | null;
  allowedOrigins: string[];
  trustProxy: boolean | string[] | ((address: string, hop: number) => boolean);
  cookieSecure: "auto" | boolean;
  history: { sampleSec: number; retentionMin: number };
  events: { retentionCount: number; retentionDays: number };
  demo: {
    maxSessions: number;
    idleMs: number;
    maxAgeMs: number;
    sessionsPerIpPerHour: number;
    staleAfterSec: number;
    tickMs: number;
  };
  waitlist: { enabled: boolean; ipLimit: number; ipWindowMs: number; globalHourly: number };
  ai: {
    enabled: boolean;
    provider: "anthropic" | "none";
    apiKey: string | null;
    baseUrl: string | null;
    model: string;
    effort: "low" | "medium" | "high";
    fallbacks: "default" | "off";
    timeoutMs: number;
    maxOutputTokens: number;
    maxContextChars: number;
    maxHistoryTurns: number;
    sessionLimitPerHour: number;
    ipLimitPerHour: number;
    dailyCap: number;
    maxConcurrency: number;
  };
  onboard: {
    passwordHash: string | null;
    sessionHours: number;
    vesselProfileFile: string | null;
    mappingFile: string | null;
    signalkUrl: string | null;
    signalkToken: string | null;
    haUrl: string | null;
    haToken: string | null;
  };
  openCpnUrl: string | null;
  operator: { name: string | null; contactEmail: string | null };
  /** Directory with our-story.md, roadmap.json and starter posts. */
  contentDir: string | null;
  cms: CmsConfig;
  newsletter: NewsletterConfig;
}

export interface CmsConfig {
  provider: "none" | "ghost";
  /** Usable Ghost settings, or null when not configured / misconfigured. */
  ghost: { url: string; contentKey: string; siteTag: string } | null;
  mediaOrigins: string[];
  timeoutMs: number;
  ttlMs: number;
  staleMaxMs: number;
  /** Configuration problems (no secret values). Non-empty means the journal is unavailable. */
  problems: string[];
}

export class ConfigError extends Error {}

function locateUp(start: string, rel: string): string | null {
  let dir = start;
  for (let i = 0; i < 6; i++) {
    const candidate = path.join(dir, rel);
    if (fs.existsSync(candidate)) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

function parseTrustProxy(v: string | null): Config["trustProxy"] {
  if (v === null || v === "false") return false;
  if (v === "true") return true;
  if (/^\d+$/.test(v)) {
    // Trust exactly N proxy hops (e.g. 1 = the reverse proxy in front of James).
    const hops = Number(v);
    return (_address: string, hop: number) => hop < hops;
  }
  return v.split(",").map((s) => s.trim()).filter(Boolean);
}

const GHOST_CONTENT_KEY = /^[a-f0-9]{26}$/;

function originOf(v: string): string | null {
  try {
    const u = new URL(v);
    return u.protocol === "https:" || u.protocol === "http:" ? u.origin : null;
  } catch {
    return null;
  }
}

function parseCms(e: Env): CmsConfig {
  const problems: string[] = [];
  const mediaOrigins = new Set<string>();
  for (const o of (e.JAMES_CMS_MEDIA_ORIGINS ?? "").split(",").map((s) => s.trim()).filter(Boolean)) {
    const origin = originOf(o);
    if (origin) mediaOrigins.add(origin);
    else problems.push("JAMES_CMS_MEDIA_ORIGINS must be a comma-separated list of http(s) origins.");
  }
  let ghost: CmsConfig["ghost"] = null;
  if (e.JAMES_CMS_PROVIDER === "ghost") {
    const url = e.JAMES_CMS_URL ? originOf(e.JAMES_CMS_URL) && e.JAMES_CMS_URL.replace(/\/+$/, "") : null;
    if (!e.JAMES_CMS_URL) problems.push("JAMES_CMS_URL is required when JAMES_CMS_PROVIDER=ghost.");
    else if (!url) problems.push("JAMES_CMS_URL must be an http(s) URL.");
    const key = e.JAMES_CMS_CONTENT_API_KEY;
    if (!key) problems.push("JAMES_CMS_CONTENT_API_KEY is required when JAMES_CMS_PROVIDER=ghost.");
    else if (key.includes(":")) problems.push("JAMES_CMS_CONTENT_API_KEY looks like an Admin API key. Use the read-only Content API key; never give James an admin key.");
    else if (!GHOST_CONTENT_KEY.test(key)) problems.push("JAMES_CMS_CONTENT_API_KEY does not look like a Ghost Content API key (26 hexadecimal characters).");
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(e.JAMES_CMS_SITE_TAG)) problems.push("JAMES_CMS_SITE_TAG must be a tag slug such as hash-site-james.");
    if (url && !mediaOrigins.size) mediaOrigins.add(new URL(url).origin);
    if (url && key && problems.length === 0) ghost = { url, contentKey: key, siteTag: e.JAMES_CMS_SITE_TAG };
  }
  return {
    provider: e.JAMES_CMS_PROVIDER,
    ghost,
    mediaOrigins: [...mediaOrigins],
    timeoutMs: e.JAMES_CMS_TIMEOUT_MS,
    ttlMs: e.JAMES_CMS_CACHE_TTL_SEC * 1000,
    staleMaxMs: e.JAMES_CMS_STALE_MAX_HOURS * 3600_000,
    problems,
  };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    const msg = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new ConfigError(`Invalid configuration: ${msg}`);
  }
  const e = parsed.data;
  const here = path.dirname(fileURLToPath(import.meta.url));
  const fixturesDir = e.JAMES_FIXTURES_DIR ?? locateUp(here, "fixtures");
  if (!fixturesDir) throw new ConfigError("Could not locate the fixtures directory; set JAMES_FIXTURES_DIR.");
  const staticDir = e.JAMES_STATIC_DIR ?? locateUp(here, "public") ?? null;

  const mode = e.JAMES_MODE;
  if (mode === "onboard") {
    if (!e.JAMES_ONBOARD_PASSWORD_HASH) {
      throw new ConfigError(
        "Onboard mode requires JAMES_ONBOARD_PASSWORD_HASH. Generate one with: node apps/core/dist/cli.mjs hash-password",
      );
    }
    if (!e.JAMES_VESSEL_PROFILE_FILE) {
      throw new ConfigError("Onboard mode requires JAMES_VESSEL_PROFILE_FILE (see deploy/onboard/vessel.example.json).");
    }
  }

  const allowedOrigins = new Set<string>();
  if (e.JAMES_PUBLIC_ORIGIN) allowedOrigins.add(new URL(e.JAMES_PUBLIC_ORIGIN).origin);
  for (const o of (e.JAMES_ALLOWED_ORIGINS ?? "").split(",").map((s) => s.trim()).filter(Boolean)) {
    allowedOrigins.add(new URL(o).origin);
  }

  return {
    mode,
    contentDir: e.JAMES_CONTENT_DIR ?? ((f) => (f ? path.dirname(f) : null))(locateUp(here, path.join("content", "roadmap.json"))),
    cms: parseCms(e),
    newsletter: parseNewsletterConfig(e),
    host: e.JAMES_HOST,
    port: e.JAMES_PORT,
    dataDir: path.resolve(e.JAMES_DATA_DIR),
    fixturesDir,
    staticDir,
    logLevel: e.JAMES_LOG_LEVEL,
    publicOrigin: e.JAMES_PUBLIC_ORIGIN ? new URL(e.JAMES_PUBLIC_ORIGIN).origin : null,
    allowedOrigins: [...allowedOrigins],
    trustProxy: parseTrustProxy(e.JAMES_TRUST_PROXY),
    cookieSecure: e.JAMES_COOKIE_SECURE === "auto" ? "auto" : e.JAMES_COOKIE_SECURE === "true",
    history: {
      sampleSec: e.JAMES_HISTORY_SAMPLE_SEC,
      retentionMin: e.JAMES_HISTORY_RETENTION_MIN || (mode === "demo" ? 90 : 26 * 60),
    },
    events: {
      retentionCount: e.JAMES_EVENT_RETENTION_COUNT || (mode === "demo" ? 100 : 2000),
      retentionDays: e.JAMES_EVENT_RETENTION_DAYS,
    },
    demo: {
      maxSessions: e.JAMES_DEMO_MAX_SESSIONS,
      idleMs: e.JAMES_DEMO_IDLE_MINUTES * 60_000,
      maxAgeMs: e.JAMES_DEMO_MAX_AGE_HOURS * 3600_000,
      sessionsPerIpPerHour: e.JAMES_DEMO_SESSIONS_PER_IP_PER_HOUR,
      staleAfterSec: e.JAMES_DEMO_STALE_AFTER_SEC,
      tickMs: e.JAMES_DEMO_TICK_MS,
    },
    waitlist: {
      // Public signup is never available on the onboard build.
      enabled: mode === "demo" && e.JAMES_WAITLIST_ENABLED,
      ipLimit: e.JAMES_WAITLIST_IP_LIMIT,
      ipWindowMs: e.JAMES_WAITLIST_IP_WINDOW_MIN * 60_000,
      globalHourly: e.JAMES_WAITLIST_GLOBAL_HOURLY,
    },
    ai: {
      enabled: e.JAMES_AI_ENABLED && e.JAMES_AI_PROVIDER !== "none",
      provider: e.JAMES_AI_PROVIDER,
      apiKey: e.ANTHROPIC_API_KEY,
      baseUrl: e.JAMES_AI_BASE_URL,
      model: e.JAMES_AI_MODEL,
      effort: e.JAMES_AI_EFFORT,
      fallbacks: e.JAMES_AI_FALLBACKS,
      timeoutMs: e.JAMES_AI_TIMEOUT_MS,
      maxOutputTokens: e.JAMES_AI_MAX_OUTPUT_TOKENS,
      maxContextChars: e.JAMES_AI_MAX_CONTEXT_CHARS,
      maxHistoryTurns: e.JAMES_AI_MAX_HISTORY_TURNS,
      sessionLimitPerHour: e.JAMES_AI_SESSION_LIMIT_PER_HOUR,
      ipLimitPerHour: e.JAMES_AI_IP_LIMIT_PER_HOUR,
      dailyCap: e.JAMES_AI_DAILY_CAP,
      maxConcurrency: e.JAMES_AI_MAX_CONCURRENCY,
    },
    onboard: {
      passwordHash: e.JAMES_ONBOARD_PASSWORD_HASH,
      sessionHours: e.JAMES_ONBOARD_SESSION_HOURS,
      vesselProfileFile: e.JAMES_VESSEL_PROFILE_FILE,
      mappingFile: e.JAMES_MAPPING_FILE,
      signalkUrl: e.JAMES_SIGNALK_URL,
      signalkToken: e.JAMES_SIGNALK_TOKEN,
      haUrl: e.JAMES_HA_URL,
      haToken: e.JAMES_HA_TOKEN,
    },
    openCpnUrl: e.JAMES_OPENCPN_URL,
    operator: { name: e.JAMES_OPERATOR_NAME, contactEmail: e.JAMES_CONTACT_EMAIL },
  };
}
