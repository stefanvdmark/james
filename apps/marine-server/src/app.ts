import fs from "node:fs";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import path from "node:path";
import type { Duplex } from "node:stream";
import { WebSocketServer, type WebSocket } from "ws";
import {
  DEMO_SCENARIOS,
  resolveAppUrl,
  type AppDefinition,
  type AppStatus,
  type Capabilities,
  type DemoScenario,
  type StreamMessage,
} from "@james/marine";
import { VesselModeSchema, type AppConfig } from "@james/marine/schema";
import type { LoadedConfig } from "./config.js";
import { DataHub } from "./hub.js";
import { DemoFeeds } from "./demo.js";
import { SignalKAdapter } from "./adapters/signalk.js";
import { HomeAssistantAdapter } from "./adapters/homeassistant.js";
import type { Logger } from "./adapters/common.js";
import { StateStore } from "./persist.js";
import { Limiter, Sessions, verifyPassword } from "./auth.js";
import { VncProxy } from "./vnc.js";
import { collectHealth } from "./system.js";
import { Cached, probeHttp, probeTcp } from "./probes.js";
import { NavigationController } from "./opencpn/controller.js";
import type { NavCommand, NavStreamMessage, WeatherPlanInput } from "@james/marine";
import {
  CHANNEL_KINDS,
  EVENT_CATEGORIES,
  HISTORY_RANGES,
  SEVERITIES,
  SIMULATIONS,
  VESSEL_MODES,
  type ChannelKind,
  type EventCategory,
  type HistoryRange,
  type NotificationStreamMessage,
  type ServiceCheck,
  type Severity,
  type SystemHealth,
  type SimulationKind,
} from "@james/marine";
import { vesselId as resolveVesselId } from "./identity.js";
import { EventStore } from "./notify/store.js";
import { NotificationEngine, resolvePolicy, type ListFilter } from "./notify/engine.js";
import { HomeAssistantNotifier, InAppChannel, plannedChannels } from "./notify/adapters.js";
import { simulate } from "./notify/simulate.js";
import { ReliabilityMonitor, type Readers } from "./reliability/monitor.js";
import { Heartbeat } from "./reliability/heartbeat.js";

export const VERSION = "0.4.0";
export const SESSION_COOKIE = "james_session";
const MAX_BODY = 64 * 1024;
const MAX_STREAMS = 32;

export interface AppOptions extends LoadedConfig {
  log: Logger;
  clock?: () => number;
  /** Start upstream adapters (false in tests that drive adapters manually). */
  startAdapters?: boolean;
  /** Start the reliability monitor's timers (tests drive `monitor.tick()` themselves). */
  startMonitoring?: boolean;
  /** Host readers for the reliability monitor (tests). */
  readers?: Partial<Readers>;
  /** fetch used by notification channels and the heartbeat (tests). */
  fetchImpl?: typeof fetch;
}

export interface JamesServer {
  server: http.Server;
  live: DataHub;
  demo: DemoFeeds;
  store: StateStore;
  signalk: SignalKAdapter | null;
  homeassistant: HomeAssistantAdapter | null;
  vnc: VncProxy | null;
  navigation: NavigationController | null;
  vesselId: string;
  events: EventStore;
  engine: NotificationEngine;
  monitor: ReliabilityMonitor;
  heartbeat: Heartbeat;
  homeassistantNotifier: HomeAssistantNotifier;
  close(): Promise<void>;
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
};

function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (header ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

export function createJamesServer(o: AppOptions): JamesServer {
  const { config, secrets, mapping, log } = o;
  const clock = o.clock ?? Date.now;
  const store = new StateStore(o.dataDir, clock);
  const live = new DataHub("live", mapping.bindings, { clock });
  const demo = new DemoFeeds(clock);
  const sessions = new Sessions(config.auth.sessionHours * 3600_000, clock);
  const loginLimiter = new Limiter(10, 15 * 60_000, clock);

  const signalk =
    config.signalk.enabled && mapping.signalk.size
      ? new SignalKAdapter({ url: config.signalk.url, token: secrets.signalkToken ?? null, bindings: mapping.signalk, metrics: mapping.metrics, hub: live, log, clock })
      : null;
  if (!signalk) live.setSource({ id: "signalk", label: "Signal K", state: "not_configured", lastMessageAt: null, detail: "Signal K integration is disabled." });
  const homeassistant =
    config.homeassistant.enabled && mapping.homeassistant.size
      ? new HomeAssistantAdapter({ url: config.homeassistant.url, token: secrets.homeassistantToken ?? null, bindings: mapping.homeassistant, metrics: mapping.metrics, hub: live, log, clock })
      : null;
  if (!homeassistant) {
    live.setSource({ id: "homeassistant", label: "Home Assistant", state: "not_configured", lastMessageAt: null, detail: "No Home Assistant entities are mapped." });
  }

  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024, perMessageDeflate: false });
  const vncWss = new WebSocketServer({
    noServer: true,
    maxPayload: 1024 * 1024,
    perMessageDeflate: false,
    handleProtocols: (protocols) => (protocols.has("binary") ? "binary" : false),
  });
  const vnc = config.vnc.enabled ? new VncProxy(config.vnc.upstream, config.vnc.maxClients, vncWss, log) : null;

  // Experimental Navigation view (OpenCPN). Nothing runs unless the flag is on.
  const navigation = config.experiments.navigation ? new NavigationController({ config, secrets, dataDir: o.dataDir, log, clock }) : null;

  // Reliability monitoring and the notification engine.
  const vesselId = resolveVesselId(config.vessel.id, o.dataDir);
  const events = new EventStore(o.dataDir, { ...config.notifications.storage, clock, log });
  const homeassistantNotifier = new HomeAssistantNotifier({
    url: config.homeassistant.url,
    token: secrets.homeassistantNotifyToken ?? secrets.homeassistantToken ?? null,
    enabled: config.notifications.homeassistant.enabled,
    recipients: config.notifications.homeassistant.recipients,
    timeoutSec: config.notifications.homeassistant.timeoutSec,
    iosCriticalForCritical: config.notifications.homeassistant.iosCriticalForCritical,
    log,
    fetchImpl: o.fetchImpl,
  });
  const engine = new NotificationEngine({
    store: events,
    vesselId,
    config: config.notifications,
    adapters: [new InAppChannel(), homeassistantNotifier, ...plannedChannels()],
    mode: () => store.mode.mode,
    clock,
    log,
  });
  const heartbeat: Heartbeat = new Heartbeat({
    config: config.heartbeat,
    token: secrets.heartbeatToken ?? null,
    vesselId,
    version: VERSION,
    health: () => ({ level: monitor.overview().overall.level, activeAlarms: engine.summary().activeAlarms }),
    clock,
    log,
    fetchImpl: o.fetchImpl,
  });
  const monitor: ReliabilityMonitor = new ReliabilityMonitor({ config, mapping, dataDir: o.dataDir, hub: live, engine, heartbeat, mode: () => store.mode.mode, version: VERSION, vesselId, clock, log, readers: o.readers });
  const streamSenders = new Set<(m: NotificationStreamMessage) => void>();
  engine.subscribe(() => {
    if (!streamSenders.size) return;
    const m: NotificationStreamMessage = { type: "notifications", summary: engine.summary() };
    for (const send of streamSenders) send(m);
  });

  let streams = 0;

  // --- request helpers ---------------------------------------------------

  const forwarded = (req: IncomingMessage, name: string) => {
    if (!config.server.trustProxy) return undefined;
    const v = req.headers[name];
    return typeof v === "string" ? v.split(",")[0]!.trim() : undefined;
  };
  const requestProto = (req: IncomingMessage) => forwarded(req, "x-forwarded-proto") ?? ((req.socket as { encrypted?: boolean }).encrypted ? "https" : "http");
  const requestHost = (req: IncomingMessage) => forwarded(req, "x-forwarded-host") ?? req.headers.host ?? "localhost";
  const requestHostname = (req: IncomingMessage) => {
    try {
      return new URL(`http://${requestHost(req)}`).hostname;
    } catch {
      return "localhost";
    }
  };

  const allowedOrigins = new Set(config.server.allowedOrigins.map((u) => new URL(u).origin));
  const originAllowed = (req: IncomingMessage): boolean => {
    const origin = req.headers.origin;
    if (!origin) return false;
    if (allowedOrigins.has(origin)) return true;
    try {
      const o2 = new URL(origin);
      // Same host as the one the browser used to reach James (any scheme the proxy terminated).
      return o2.host === requestHost(req) || o2.host === req.headers.host;
    } catch {
      return false;
    }
  };

  const authenticated = (req: IncomingMessage) => config.auth.mode === "none" || sessions.valid(parseCookies(req.headers.cookie)[SESSION_COOKIE]);

  const securityHeaders = (req: IncomingMessage, res: ServerResponse) => {
    const host = requestHost(req);
    const hostname = requestHostname(req);
    const frameSrc = new Set<string>();
    for (const a of config.apps) {
      if (a.embed === "iframe" && a.launch.type === "url") {
        try {
          frameSrc.add(new URL(resolveAppUrl(a.launch.url, { hostname, protocol: requestProto(req) })).origin);
        } catch {
          /* ignore */
        }
      }
    }
    res.setHeader(
      "Content-Security-Policy",
      [
        "default-src 'self'",
        "script-src 'self'",
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data: blob:",
        "font-src 'self'",
        `connect-src 'self' ws://${host} wss://${host}`,
        `frame-src ${frameSrc.size ? [...frameSrc].join(" ") : "'none'"}`,
        "frame-ancestors 'self'",
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'self'",
      ].join("; "),
    );
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "same-origin");
    res.setHeader("X-Frame-Options", "SAMEORIGIN");
    res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=(), fullscreen=(self)");
  };

  const json = (res: ServerResponse, status: number, body: unknown) => {
    const data = JSON.stringify(body);
    res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "Content-Length": Buffer.byteLength(data) });
    res.end(data);
  };
  const fail = (res: ServerResponse, status: number, error: string, message: string) => json(res, status, { error, message });

  const readBody = (req: IncomingMessage): Promise<unknown> =>
    new Promise((resolve, reject) => {
      if (!/^application\/json\b/.test(req.headers["content-type"] ?? "")) return reject(Object.assign(new Error("JSON required"), { status: 415 }));
      let size = 0;
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => {
        size += c.length;
        if (size > MAX_BODY) {
          reject(Object.assign(new Error("Too large"), { status: 413 }));
          req.destroy();
        } else chunks.push(c);
      });
      req.on("end", () => {
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"));
        } catch {
          reject(Object.assign(new Error("Invalid JSON"), { status: 400 }));
        }
      });
      req.on("error", reject);
    });

  // --- applications -----------------------------------------------------

  const appDefs: AppDefinition[] = config.apps.map((a: AppConfig) => ({
    id: a.id,
    name: a.name,
    description: a.description,
    icon: a.icon,
    category: a.category,
    tier: a.tier,
    launch: a.launch,
    embed: a.embed,
    probed: Boolean(a.probe),
    alternateUrl: a.alternateUrl,
    alternateLabel: a.alternateLabel,
  }));
  const appStatus = new Cached<AppStatus[]>(20_000, async () =>
    Promise.all(
      config.apps.map(async (a): Promise<AppStatus> => {
        const p = a.probe;
        let r: Awaited<ReturnType<typeof probeHttp>> | null = null;
        if (a.launch.type === "desktop" || a.embed === "vnc") {
          r = vnc ? await probeVnc() : { state: "down", detail: "Remote desktop is disabled", latencyMs: null };
        } else if (p?.type === "http" && p.url) r = await probeHttp(p.url);
        else if (p?.type === "tcp" && p.host && p.port) r = await probeTcp(p.host, p.port);
        return {
          id: a.id,
          availability: r === null ? "unknown" : r.state === "up" ? "available" : "unavailable",
          checkedAt: new Date(clock()).toISOString(),
          detail: r?.detail ?? null,
        };
      }),
    ),
  );
  const probeVnc = async () => {
    const u = new URL(config.vnc.upstream.replace(/^ws/, "http"));
    return probeTcp(u.hostname, Number(u.port || (u.protocol === "https:" ? 443 : 80)));
  };

  const capabilities = (): Capabilities => {
    const b = mapping.bindings;
    const has = (prefix: string) => Object.keys(b).some((id) => id.startsWith(prefix));
    return {
      signalk: Boolean(signalk),
      homeassistant: Boolean(homeassistant && secrets.homeassistantToken),
      vnc: Boolean(vnc),
      freeboard: config.apps.some((a) => a.id === "freeboard-sk"),
      anchorAlarm: config.apps.some((a) => a.id === "anchor-alarm") || has("navigation.anchor"),
      energy: has("energy."),
      climate: has("climate."),
      water: has("water."),
      demo: config.demo.enabled,
      control: false,
    };
  };

  const health = new Cached(5_000, (): Promise<SystemHealth> => {
    // Reuse the monitor's latest service and internet results (no second set of probes).
    const ov = monitor.overview();
    const services: ServiceCheck[] | undefined = ov.lastCheckAt
      ? ov.services.map((s) => ({ id: s.id, name: s.name, kind: "http", state: s.level === "unhealthy" ? "down" : s.level === "healthy" || s.level === "degraded" ? "up" : "unknown", detail: s.summary, latencyMs: s.responseMs }))
      : undefined;
    const inet = ov.connectivity.find((l) => l.id === "internet");
    const internet = inet ? { state: inet.state === "up" || inet.state === "down" ? inet.state : inet.state === "disabled" ? ("disabled" as const) : ("unknown" as const), detail: inet.detail } : undefined;
    return collectHealth(config, { version: VERSION, clients: streams, services, internet });
  });

  // --- static files -----------------------------------------------------

  const staticRoot = path.resolve(o.staticDir);
  const serveStatic = (req: IncomingMessage, res: ServerResponse, urlPath: string) => {
    let rel = decodeURIComponent(urlPath);
    if (rel.includes("\0")) return fail(res, 400, "bad_request", "Invalid path.");
    const isAsset = /^\/(assets|fonts)\//.test(rel) || /\.(svg|png|ico|webmanifest|txt)$/.test(rel);
    if (!isAsset) rel = "/index.html"; // SPA routes
    const file = path.resolve(staticRoot, "." + rel);
    if (!file.startsWith(staticRoot + path.sep)) return fail(res, 404, "not_found", "Not found.");
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
      if (rel === "/index.html") {
        res.writeHead(503, { "Content-Type": "text/plain; charset=utf-8" });
        return res.end("The James interface has not been built. Run: pnpm build:marine");
      }
      return fail(res, 404, "not_found", "Not found.");
    }
    const type = MIME[path.extname(file)] ?? "application/octet-stream";
    const headers: Record<string, string> = {
      "Content-Type": type,
      "Cache-Control": rel.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache",
    };
    let body = file;
    if (/\bgzip\b/.test(String(req.headers["accept-encoding"] ?? "")) && fs.existsSync(file + ".gz")) {
      body = file + ".gz";
      headers["Content-Encoding"] = "gzip";
      headers["Vary"] = "Accept-Encoding";
    }
    headers["Content-Length"] = String(fs.statSync(body).size);
    res.writeHead(200, headers);
    if (req.method === "HEAD") return res.end();
    fs.createReadStream(body).pipe(res);
  };

  // --- routes -----------------------------------------------------------

  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    securityHeaders(req, res);
    const url = new URL(req.url ?? "/", "http://james.local");
    const p = url.pathname;
    const method = req.method ?? "GET";

    if (!p.startsWith("/api/")) {
      if (method !== "GET" && method !== "HEAD") return fail(res, 405, "method_not_allowed", "Method not allowed.");
      return serveStatic(req, res, p);
    }
    if (method !== "GET" && method !== "HEAD" && !originAllowed(req)) return fail(res, 403, "forbidden_origin", "Cross-origin request rejected.");

    if (p === "/api/v1/health" && method === "GET") return json(res, 200, { status: "ok", version: VERSION });
    if (p === "/api/v1/session" && method === "GET") {
      return json(res, 200, { authRequired: config.auth.mode === "password", authenticated: authenticated(req) });
    }
    if (p === "/api/v1/session/login" && method === "POST") {
      const ip = forwarded(req, "x-forwarded-for") ?? req.socket.remoteAddress ?? "?";
      if (!loginLimiter.take(ip)) return fail(res, 429, "rate_limited", "Too many attempts. Wait 15 minutes.");
      const body = (await readBody(req)) as { password?: unknown };
      if (config.auth.mode === "none") return json(res, 200, { authenticated: true });
      if (typeof body.password !== "string" || body.password.length > 1024 || !verifyPassword(body.password, secrets.passwordHash!)) {
        return fail(res, 401, "invalid_credentials", "That password is not correct.");
      }
      const token = sessions.create();
      const secure = requestProto(req) === "https" ? "; Secure" : "";
      res.setHeader("Set-Cookie", `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${config.auth.sessionHours * 3600}${secure}`);
      return json(res, 200, { authenticated: true });
    }
    if (p === "/api/v1/session/logout" && method === "POST") {
      sessions.revoke(parseCookies(req.headers.cookie)[SESSION_COOKIE]);
      res.setHeader("Set-Cookie", `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`);
      return json(res, 200, { authenticated: false });
    }

    if (!authenticated(req)) return fail(res, 401, "unauthenticated", "Please sign in.");

    if (p === "/api/v1/bootstrap" && method === "GET") {
      return json(res, 200, {
        version: VERSION,
        vessel: config.vessel,
        auth: { mode: config.auth.mode },
        capabilities: capabilities(),
        apps: appDefs,
        metrics: [...mapping.metrics.values()],
        bindings: mapping.bindings,
        mode: store.mode,
        layouts: { helm: store.layout("helm"), overview: store.layout("overview") },
        vnc: { enabled: Boolean(vnc), label: config.vnc.label },
        demo: { enabled: config.demo.enabled, scenarios: DEMO_SCENARIOS },
        experiments: { navigation: Boolean(navigation) },
        serverTime: clock(),
      });
    }
    if (p === "/api/v1/system" && method === "GET") return json(res, 200, await health.get());
    if (p === "/api/v1/apps/status" && method === "GET") return json(res, 200, { apps: await appStatus.get() });
    if (p === "/api/v1/mode") {
      if (method === "GET") return json(res, 200, store.mode);
      if (method === "PUT") {
        const body = (await readBody(req)) as { mode?: unknown };
        const m = VesselModeSchema.safeParse(body.mode);
        if (!m.success) return fail(res, 400, "bad_request", "Unknown vessel mode.");
        const state = store.setMode(m.data);
        log.info({ area: "mode", mode: m.data }, "Vessel operating mode changed");
        return json(res, 200, state);
      }
    }
    const lm = p.match(/^\/api\/v1\/layouts\/(helm|overview)$/);
    if (lm) {
      const kind = lm[1] as "helm" | "overview";
      if (method === "GET") return json(res, 200, store.layout(kind));
      if (method === "PUT") {
        const body = (await readBody(req)) as { id?: unknown };
        if (body.id !== kind) return fail(res, 400, "bad_request", "Layout id does not match the URL.");
        try {
          return json(res, 200, store.saveLayout(body));
        } catch {
          return fail(res, 400, "bad_request", "Invalid layout.");
        }
      }
      if (method === "DELETE") return json(res, 200, store.resetLayout(kind));
    }
    if (p.startsWith("/api/v1/opencpn/")) {
      if (!navigation) return fail(res, 404, "not_found", "The Navigation experiment is not enabled.");
      return handleNavigation(req, res, p, method, navigation);
    }
    if (p === "/api/v1/reliability" && method === "GET") return json(res, 200, monitor.overview());
    if (p === "/api/v1/reliability/history" && method === "GET") {
      const range = (url.searchParams.get("range") ?? "24h") as HistoryRange;
      if (!HISTORY_RANGES.includes(range)) return fail(res, 400, "bad_request", "range must be 24h, 7d or 30d.");
      return json(res, 200, monitor.historyQuery(range));
    }
    if (p === "/api/v1/reliability/overhead" && method === "GET") {
      const m = process.memoryUsage();
      return json(res, 200, { ...monitor.overhead(), eventsFileBytes: events.fileBytes(), eventsStored: events.size, eventsWrites: events.writes, rssBytes: m.rss, heapUsedBytes: m.heapUsed, uptimeSec: Math.round(process.uptime()) });
    }
    if ((p === "/api/v1/events" || p === "/api/v1/notifications") && method === "GET") {
      const q = url.searchParams;
      const list = (k: string) => (q.get(k) ?? "").split(",").map((x) => x.trim()).filter(Boolean);
      const filter: ListFilter = {
        scope: p === "/api/v1/notifications" ? "notifications" : "timeline",
        severities: list("severity").filter((x): x is Severity => (SEVERITIES as readonly string[]).includes(x)),
        categories: list("category").filter((x): x is EventCategory => (EVENT_CATEGORIES as readonly string[]).includes(x)),
        state: q.get("state") === "active" ? "active" : q.get("state") === "resolved" ? "resolved" : "all",
        includeDismissed: q.get("dismissed") === "1",
        includeSimulated: q.get("simulated") !== "0",
        limit: Math.min(500, Math.max(1, Number(q.get("limit")) || 100)),
        before: q.get("before") ?? undefined,
      };
      return json(res, 200, { events: engine.list(filter), summary: engine.summary() });
    }
    if (p === "/api/v1/notifications/read-all" && method === "POST") return json(res, 200, { marked: engine.markAllRead(), summary: engine.summary() });
    if (p === "/api/v1/notifications/channels" && method === "GET") {
      const mode = store.mode.mode;
      return json(res, 200, {
        channels: engine.channels(),
        mode,
        policies: Object.fromEntries(EVENT_CATEGORIES.map((c) => [c, resolvePolicy(config.notifications, c, mode)])),
        modes: Object.fromEntries(VESSEL_MODES.map((m) => [m, Object.fromEntries(EVENT_CATEGORIES.map((c) => [c, resolvePolicy(config.notifications, c, m)]))])),
        retry: config.notifications.retry,
      });
    }
    if (p === "/api/v1/notifications/test" && method === "POST") {
      const b = (await readBody(req)) as { severity?: unknown; channel?: unknown; recipient?: unknown; message?: unknown };
      const severity = (SEVERITIES as readonly unknown[]).includes(b.severity) ? (b.severity as Severity) : "INFO";
      const channel = (CHANNEL_KINDS as readonly unknown[]).includes(b.channel) ? (b.channel as ChannelKind) : "in_app";
      const text = typeof b.message === "string" && b.message.trim() ? b.message.trim().slice(0, 300) : "Test notification from James.";
      const adapter = engine.channels().find((c) => c.id === channel);
      const recipients = channel === "in_app" ? [] : typeof b.recipient === "string" && b.recipient ? [b.recipient] : (adapter?.recipients.map((r) => r.id) ?? []);
      if (channel !== "in_app" && adapter?.recipients.length && recipients.some((r) => !adapter.recipients.some((x) => x.id === r))) return fail(res, 400, "bad_request", "Unknown recipient.");
      const e = engine.record({
        dedupKey: `test:${Date.now()}`,
        type: "test.notification",
        category: "test",
        severity,
        title: "Test notification",
        message: text,
        source: "user.test",
        test: true,
        link: "/notifications",
        context: { channel, requestedRecipient: (b.recipient as string) ?? null },
        targets: channel === "in_app" ? [] : (recipients.length ? recipients : [null]).map((r) => ({ channel, recipient: r })),
      });
      // A test must show up in the Notification Center whatever the category policy says.
      if (!e.notify) {
        e.notify = true;
        e.deliveries.unshift({ id: `${e.id}-in-app`, channel: "in_app", recipient: null, reason: "test", status: "delivered", attempts: 1, createdAt: e.createdAt, lastAttemptAt: e.createdAt, nextAttemptAt: null, submittedAt: e.createdAt, error: null, evidence: "stored_locally" });
        events.put(e);
      }
      const settled = (await engine.settle(e.id, (config.notifications.homeassistant.timeoutSec + 2) * 1000)) ?? e;
      log.info({ area: "notify", channel, severity }, "Test notification sent");
      return json(res, 200, { event: settled, deliveries: settled.deliveries });
    }
    if (p === "/api/v1/notifications/simulate" && method === "POST") {
      const b = (await readBody(req)) as { kind?: unknown; deliver?: unknown };
      if (!(SIMULATIONS as readonly unknown[]).includes(b.kind)) return fail(res, 400, "bad_request", `kind must be one of ${SIMULATIONS.join(", ")}.`);
      const svc = config.system.services.find((x) => x.monitor !== false);
      const out = simulate(engine, b.kind as SimulationKind, { deliver: b.deliver === true, serviceName: svc?.name });
      log.info({ area: "notify", simulation: b.kind, deliver: b.deliver === true }, "Simulation run (no real equipment or service touched)");
      return json(res, 200, { events: out, summary: engine.summary() });
    }
    const nm = p.match(/^\/api\/v1\/notifications\/([0-9a-f-]{36})\/(ack|read|dismiss)$/);
    if (nm && method === "POST") {
      const [, id, action] = nm;
      if (action === "dismiss") {
        const r = engine.dismiss(id!);
        if (!r.ok) return r.reason === "not_found" ? fail(res, 404, "not_found", "No such notification.") : fail(res, 409, "active_alarm", "An active alarm cannot be dismissed. Acknowledge it; it can be dismissed once it has cleared.");
        return json(res, 200, { event: r.event, summary: engine.summary() });
      }
      const e = action === "ack" ? engine.acknowledge(id!) : engine.markRead(id!);
      if (!e) return fail(res, 404, "not_found", "No such notification.");
      return json(res, 200, { event: e, summary: engine.summary() });
    }
    if (p === "/api/v1/homeassistant/entities" && method === "GET") {
      if (!homeassistant) return fail(res, 409, "not_configured", "Home Assistant is not configured.");
      try {
        return json(res, 200, { entities: await homeassistant.discover() });
      } catch (err) {
        return fail(res, 503, "unavailable", (err as Error).message);
      }
    }
    return fail(res, 404, "not_found", "Not found.");
  };

  const handleNavigation = async (req: IncomingMessage, res: ServerResponse, p: string, method: string, nav: NavigationController) => {
    if (p === "/api/v1/opencpn/state" && method === "GET") return json(res, 200, nav.state());
    if (p === "/api/v1/opencpn/command" && method === "POST") {
      const body = (await readBody(req)) as Partial<NavCommand>;
      if (typeof body.op !== "string" || typeof body.requestId !== "string" || typeof body.clientId !== "string" || body.requestId.length > 80 || body.clientId.length > 80) {
        return fail(res, 400, "bad_request", "op, requestId and clientId are required.");
      }
      const cmd: NavCommand = {
        op: body.op as NavCommand["op"],
        requestId: body.requestId,
        clientId: body.clientId,
        clientLabel: typeof body.clientLabel === "string" ? body.clientLabel.slice(0, 40) : undefined,
        confirm: body.confirm === true,
        args: body.args && typeof body.args === "object" ? body.args : {},
      };
      const result = await nav.command(cmd);
      log.info({ area: "opencpn", op: cmd.op, outcome: result.outcome, client: cmd.clientLabel }, "Navigation command");
      return json(res, 200, result);
    }
    try {
      if (p === "/api/v1/opencpn/weather" && method === "GET") return json(res, 200, await nav.weatherOverview());
      if (p === "/api/v1/opencpn/weather/check" && method === "POST") {
        const b = (await readBody(req)) as Partial<WeatherPlanInput>;
        const pt = (x: unknown) => {
          const q = x as { lat?: unknown; lon?: unknown; label?: unknown } | undefined;
          const lat = Number(q?.lat);
          const lon = Number(q?.lon);
          return Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 85 && Math.abs(lon) <= 180 ? { lat, lon, label: String(q?.label ?? "").slice(0, 60) || `${lat.toFixed(3)}, ${lon.toFixed(3)}` } : null;
        };
        const from = pt(b.from);
        const to = pt(b.to);
        const departure = Number(b.departure);
        const expectedSpeedKn = Number(b.expectedSpeedKn);
        if (!from || !to || !Number.isFinite(departure) || !(expectedSpeedKn > 0 && expectedSpeedKn < 40)) return fail(res, 400, "bad_request", "from, to, departure and expectedSpeedKn are required.");
        const preset = b.preset === "comfort" || b.preset === "performance" ? b.preset : "balanced";
        return json(res, 200, await nav.weatherPlanCheck({ from, to, departure, expectedSpeedKn, preset }));
      }
      if (p === "/api/v1/opencpn/log" && method === "GET") return json(res, 200, await nav.openCpnLog(200));
    } catch (err) {
      return fail(res, 503, "unavailable", (err as Error).message);
    }
    return fail(res, 404, "not_found", "Not found.");
  };

  const server = http.createServer((req, res) => {
    handle(req, res).catch((err: Error & { status?: number }) => {
      if (res.headersSent) return res.destroy();
      if (err.status && err.status < 500) return fail(res, err.status, "bad_request", err.message);
      log.warn({ area: "http", error: err.message }, "Request failed");
      fail(res, 500, "internal_error", "Something went wrong.");
    });
  });
  server.headersTimeout = 15_000;
  server.requestTimeout = 30_000;

  // --- WebSockets -------------------------------------------------------

  const reject = (socket: Duplex, code: number, text: string) => {
    socket.end(`HTTP/1.1 ${code} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  };

  server.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url ?? "/", "http://james.local");
    if (!originAllowed(req)) return reject(socket, 403, "Forbidden");
    if (!authenticated(req)) return reject(socket, 401, "Unauthorized");
    if (url.pathname === "/api/v1/vnc") {
      if (!vnc) return reject(socket, 404, "Not Found");
      return vnc.handleUpgrade(req, socket, head);
    }
    if (url.pathname !== "/api/v1/stream") return reject(socket, 404, "Not Found");
    if (streams >= MAX_STREAMS) return reject(socket, 429, "Too Many Requests");
    const feed = url.searchParams.get("feed") === "demo" ? "demo" : "live";
    if (feed === "demo" && !config.demo.enabled) return reject(socket, 403, "Forbidden");
    const scenarioParam = url.searchParams.get("scenario");
    const scenario: DemoScenario = DEMO_SCENARIOS.some((s) => s.id === scenarioParam) ? (scenarioParam as DemoScenario) : "sailing";
    wss.handleUpgrade(req, socket, head, (ws) => attachStream(ws, feed === "demo" ? demo.hub(scenario) : live));
  });

  const attachStream = (ws: WebSocket, hub: DataHub) => {
    streams++;
    const send = (m: StreamMessage) => {
      // Drop updates for clients that cannot keep up (slow remote link); the next delta catches up.
      if (ws.readyState === ws.OPEN && ws.bufferedAmount < 512 * 1024) ws.send(JSON.stringify(m));
    };
    send(hub.snapshot());
    const unsubscribe = hub.subscribe(send);
    const unsubscribeNav = navigation?.subscribe((state) => {
      const m: NavStreamMessage = { type: "opencpn", state };
      if (ws.readyState === ws.OPEN && ws.bufferedAmount < 512 * 1024) ws.send(JSON.stringify(m));
    });
    const sendNotifications = (m: NotificationStreamMessage) => {
      if (ws.readyState === ws.OPEN && ws.bufferedAmount < 512 * 1024) ws.send(JSON.stringify(m));
    };
    sendNotifications({ type: "notifications", summary: engine.summary() });
    streamSenders.add(sendNotifications);
    const heartbeat = setInterval(() => send({ type: "heartbeat", serverTime: clock() }), 10_000);
    heartbeat.unref?.();
    ws.on("message", () => {
      /* the stream is server → browser only */
    });
    ws.on("close", () => {
      streams--;
      unsubscribe();
      unsubscribeNav?.();
      streamSenders.delete(sendNotifications);
      clearInterval(heartbeat);
    });
    ws.on("error", () => ws.terminate());
  };

  if (o.startAdapters !== false) {
    signalk?.start();
    homeassistant?.start();
    navigation?.start();
  }
  monitor.start(o.startMonitoring !== false);
  if (o.startMonitoring !== false) {
    engine.start();
    heartbeat.start();
  }
  const sweep = setInterval(() => sessions.sweep(), 3600_000);
  sweep.unref();

  return {
    server,
    live,
    demo,
    store,
    signalk,
    homeassistant,
    vnc,
    navigation,
    vesselId,
    events,
    engine,
    monitor,
    heartbeat,
    homeassistantNotifier,
    async close() {
      clearInterval(sweep);
      heartbeat.stop();
      engine.stop();
      await monitor.stop();
      await navigation?.stop();
      await signalk?.stop();
      await homeassistant?.stop();
      demo.stop();
      live.stop();
      for (const c of wss.clients) c.terminate();
      for (const c of vncWss.clients) c.terminate();
      const closed = new Promise<void>((r) => server.close(() => r()));
      server.closeAllConnections?.();
      await closed;
    },
  };
}
