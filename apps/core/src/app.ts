import fs from "node:fs";
import path from "node:path";
import Fastify, { LogController, type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import fastifyCookie from "@fastify/cookie";
import fastifyStatic from "@fastify/static";
import fastifyWebsocket from "@fastify/websocket";
import { z } from "zod";
import {
  AskRequestSchema,
  JAMES_VERSION,
  MEASUREMENT_IDS,
  ScenarioActionIdSchema,
  ScenarioIdSchema,
  type HistoryResponse,
  type MeasurementId,
  type PublicConfig,
  type ServerMessage,
} from "@james/shared";
import type { Config } from "./config.js";
import { schemaVersion, type Db } from "./db/database.js";
import { loadDemoFixtures, SCENARIO_ORDER, type DemoFixtures } from "./adapters/simulator/scenarios.js";
import { ScenarioActionError } from "./adapters/simulator/engine.js";
import { DemoCapacityError, DemoRateLimitError, DemoSessionManager, type DemoSession } from "./demo/sessions.js";
import { OnboardRuntime } from "./onboard/runtime.js";
import { AuthSessions, verifyPassword } from "./onboard/auth.js";
import { buildSnapshot, type VesselContext } from "./state/context.js";
import { AssistantService } from "./assistant/service.js";
import { AnthropicProvider } from "./assistant/anthropic.js";
import type { AssistantProvider } from "./assistant/provider.js";
import { ReferenceIndex } from "./assistant/retrieval.js";
import { buildLocalSummary } from "./assistant/localSummary.js";
import { WaitlistService, cleanSource } from "./waitlist/service.js";
import { RateLimiter } from "./http/ratelimit.js";
import { apiError, cookieSecure, originAllowed, securityHeaders } from "./http/security.js";
import { ConfigError } from "./config.js";
import { loadLocalContent, type LocalContent } from "./content/files.js";
import { GhostContentSource, type JournalSource } from "./content/ghost.js";
import { JournalService } from "./content/journal.js";
import { registerContentRoutes } from "./content/routes.js";
import { NewsletterSync, type SyncOptions } from "./newsletter/sync.js";

export const DEMO_COOKIE = "james_demo";
export const AUTH_COOKIE = "james_auth";

export interface AppDeps {
  config: Config;
  db: Db;
  clock?: () => number;
  /** Override the AI provider (tests). `null` forces "not configured". */
  provider?: AssistantProvider | null;
  fixtures?: DemoFixtures;
  onboard?: OnboardRuntime;
  /** Start background timers (ticks, adapters). Tests drive time manually. */
  startBackground?: boolean;
  /** Override the journal CMS source (tests). `null` = not configured. */
  cmsSource?: JournalSource | null;
  /** Override newsletter sync options, e.g. a mock fetch (tests). */
  newsletterOptions?: SyncOptions;
}

export interface JamesApp {
  app: FastifyInstance;
  demo: DemoSessionManager | null;
  onboard: OnboardRuntime | null;
  assistant: AssistantService;
  waitlist: WaitlistService;
  journal: JournalService | null;
  newsletter: NewsletterSync | null;
  close(): Promise<void>;
}

declare module "fastify" {
  interface FastifyRequest {
    vessel?: VesselContext;
    demoSession?: DemoSession;
  }
}

export async function buildApp(deps: AppDeps): Promise<JamesApp> {
  const { config, db } = deps;
  const clock = deps.clock ?? Date.now;
  const app = Fastify({
    logger: {
      level: config.logLevel,
      redact: ["req.headers.cookie", "req.headers.authorization", "headers.cookie", "headers.authorization"],
    },
    // No per-request access logs: keeps logs bounded and avoids recording visitor IPs.
    logController: new LogController({ disableRequestLogging: true }),
    trustProxy: config.trustProxy,
    bodyLimit: 16 * 1024,
  });

  await app.register(fastifyCookie);
  await app.register(fastifyWebsocket, { options: { maxPayload: 1024 } });

  const fixtures = config.mode === "demo" ? (deps.fixtures ?? loadDemoFixtures(config.fixturesDir)) : null;
  const demo = fixtures ? new DemoSessionManager({ config, fixtures, clock }) : null;
  const onboard = config.mode === "onboard" ? (deps.onboard ?? new OnboardRuntime(config, db, app.log)) : null;
  const auth = config.mode === "onboard" ? new AuthSessions(db, config.onboard.sessionHours, clock) : null;

  const provider =
    deps.provider !== undefined
      ? deps.provider
      : config.ai.provider === "anthropic" && config.ai.apiKey
        ? new AnthropicProvider({
            apiKey: config.ai.apiKey,
            model: config.ai.model,
            effort: config.ai.effort,
            fallbacks: config.ai.fallbacks,
            timeoutMs: config.ai.timeoutMs,
            baseUrl: config.ai.baseUrl,
          })
        : null;
  const index = ReferenceIndex.fromDirectory(path.join(config.fixturesDir, "docs"));
  const assistant = new AssistantService(config.ai, db, index, provider, app.log, clock);
  // Public website features exist only in demo (public) mode — never on the boat.
  const publicSite = config.mode === "demo";
  const newsletter = publicSite
    ? new NewsletterSync(db, config.newsletter, { clock, log: app.log, ...deps.newsletterOptions })
    : null;
  const waitlist = new WaitlistService(db, clock, newsletter);

  let local: LocalContent | null = null;
  let journal: JournalService | null = null;
  if (publicSite) {
    if (!config.contentDir) throw new ConfigError("Could not locate the content directory; set JAMES_CONTENT_DIR.");
    try {
      local = loadLocalContent(config.contentDir);
    } catch (err) {
      throw new ConfigError(`Invalid site content: ${(err as Error).message}`);
    }
    const source =
      deps.cmsSource !== undefined
        ? deps.cmsSource
        : config.cms.ghost
          ? new GhostContentSource({ ...config.cms.ghost, timeoutMs: config.cms.timeoutMs, imageOrigins: config.cms.mediaOrigins, clock })
          : null;
    journal = new JournalService(source, {
      ttlMs: config.cms.ttlMs,
      staleMaxMs: config.cms.staleMaxMs,
      clock,
      onError: (err) => app.log.warn({ reason: err.reason }, "Journal CMS request failed"),
    });
  }

  const postLimiter = new RateLimiter(120, 60_000, clock);
  const waitlistIpLimiter = new RateLimiter(config.waitlist.ipLimit, config.waitlist.ipWindowMs, clock);
  const waitlistGlobalLimiter = new RateLimiter(config.waitlist.globalHourly, 3600_000, clock);
  const loginLimiter = new RateLimiter(10, 15 * 60_000, clock);
  const sweepTimer = setInterval(() => {
    postLimiter.sweep();
    waitlistIpLimiter.sweep();
    loginLimiter.sweep();
    assistant.sweep();
  }, 5 * 60_000);
  sweepTimer.unref();

  // -------------------------------------------------------------------------
  // Hooks: security headers, origin checks for state-changing requests
  // -------------------------------------------------------------------------

  app.addHook("onRequest", async (req, reply) => {
    securityHeaders(req, reply, config.cms.mediaOrigins);
    if (req.url.startsWith("/api/")) reply.header("Cache-Control", "no-store");
    if (req.method !== "GET" && req.method !== "HEAD" && req.url.startsWith("/api/")) {
      if (!originAllowed(req, config)) return apiError(reply, 403, "forbidden_origin", "Cross-origin request rejected.");
      if (!postLimiter.take(req.ip)) return apiError(reply, 429, "rate_limited", "Too many requests. Please slow down.");
    }
  });

  app.setErrorHandler((err: Error & { statusCode?: number; validation?: unknown }, req, reply) => {
    if (err.statusCode && err.statusCode < 500) {
      return apiError(reply, err.statusCode, "bad_request", err.statusCode === 413 ? "Request too large." : "Invalid request.");
    }
    req.log.error({ err: { message: err.message, name: err.name } }, "Unhandled error");
    return apiError(reply, 500, "internal_error", "Something went wrong on the server.");
  });

  // -------------------------------------------------------------------------
  // Context resolution
  // -------------------------------------------------------------------------

  const setCookie = (req: FastifyRequest, reply: FastifyReply, name: string, value: string, maxAgeSec: number, sameSite: "lax" | "strict") =>
    reply.setCookie(name, value, { path: "/", httpOnly: true, sameSite, secure: cookieSecure(req, config), maxAge: maxAgeSec });

  /** Resolves the caller's vessel context or replies 401. */
  const requireContext = async (req: FastifyRequest, reply: FastifyReply) => {
    if (demo) {
      const s = demo.get(req.cookies[DEMO_COOKIE]);
      if (!s) return apiError(reply, 401, "no_session", "Your demo session has expired. Reload to start a new one.");
      req.demoSession = s;
      req.vessel = s;
      return;
    }
    const key = auth!.validate(req.cookies[AUTH_COOKIE]);
    if (!key) return apiError(reply, 401, "unauthenticated", "Please sign in.");
    req.vessel = onboard!.contextFor(key);
  };

  // -------------------------------------------------------------------------
  // Health and config
  // -------------------------------------------------------------------------

  const startedAt = clock();
  app.get("/api/v1/health", async () => ({ status: "ok", mode: config.mode, version: JAMES_VERSION, uptimeSec: Math.round((clock() - startedAt) / 1000) }));

  app.get("/api/v1/health/ready", async (_req, reply) => {
    try {
      db.prepare("SELECT 1").get();
      return {
        status: "ready",
        mode: config.mode,
        version: JAMES_VERSION,
        database: "ok",
        schemaVersion: schemaVersion(db),
        // Adapter state is reported, not required: James stays useful and shows the
        // disconnection when a boat system is down.
        sources: onboard ? onboard.adapters.map((a) => ({ id: a.id, status: a.health().status })) : [{ id: "simulator", status: "connected" }],
        demoSessions: demo?.size ?? null,
        ai: assistant.status().available ? "available" : "unavailable",
        // Public summary only; queue counts are in the operator CLI (newsletter-status).
        journal: journal ? journal.status().status : null,
        newsletter: newsletter ? (config.newsletter.problems.length ? "misconfigured" : config.newsletter.provider) : null,
      };
    } catch {
      return reply.code(503).send({ status: "unavailable", database: "error" });
    }
  });

  app.get("/api/v1/config", async (): Promise<PublicConfig> => {
    const ai = assistant.status();
    return {
      mode: config.mode,
      version: JAMES_VERSION,
      readOnly: true,
      ai: { available: ai.available, reason: ai.reason, provider: ai.provider },
      waitlistEnabled: config.waitlist.enabled,
      operator: config.operator,
      openCpnUrl: config.mode === "onboard" ? config.openCpnUrl : null,
      newsletter: { confirmationEmail: config.newsletter.provider === "brevo" && config.newsletter.mode === "double" },
      demo: fixtures
        ? {
            scenarios: SCENARIO_ORDER.map((id) => {
              const d = fixtures.scenarios.get(id)!;
              return { id, title: d.title, summary: d.summary };
            }),
            staleThresholdSec: config.demo.staleAfterSec,
          }
        : null,
    };
  });

  // -------------------------------------------------------------------------
  // Demo-only routes (never registered in onboard mode)
  // -------------------------------------------------------------------------

  if (demo && fixtures) {
    app.post("/api/v1/demo/session", async (req, reply) => {
      const existing = demo.get(req.cookies[DEMO_COOKIE]);
      if (existing) return { scenario: existing.engine.def.id, created: false };
      try {
        const s = demo.create(req.ip);
        setCookie(req, reply, DEMO_COOKIE, s.key, Math.round(config.demo.idleMs / 1000) + 3600, "lax");
        return { scenario: s.engine.def.id, created: true };
      } catch (err) {
        if (err instanceof DemoCapacityError) return apiError(reply, 503, "demo_full", err.message);
        if (err instanceof DemoRateLimitError) return apiError(reply, 429, "rate_limited", err.message);
        throw err;
      }
    });

    let previewCache: { at: number; body: unknown } | null = null;
    app.get("/api/v1/demo/preview", async () => {
      const now = clock();
      if (!previewCache || now - previewCache.at > 30_000) {
        previewCache = { at: now, body: buildSnapshot(demo.previewContext("shore-power-lost"), 5) };
      }
      return previewCache.body;
    });

    app.post("/api/v1/demo/scenario", { preHandler: requireContext }, async (req, reply) => {
      const body = z.object({ scenarioId: ScenarioIdSchema }).safeParse(req.body);
      if (!body.success) return apiError(reply, 400, "bad_request", "Unknown scenario.");
      demo.switchScenario(req.demoSession!, body.data.scenarioId);
      return buildSnapshot(req.demoSession!);
    });

    app.post("/api/v1/demo/action", { preHandler: requireContext }, async (req, reply) => {
      const body = z.object({ action: ScenarioActionIdSchema }).safeParse(req.body);
      if (!body.success) return apiError(reply, 400, "bad_request", "Unknown action.");
      try {
        req.demoSession!.engine.act(body.data.action);
      } catch (err) {
        if (err instanceof ScenarioActionError) return apiError(reply, 409, "action_unavailable", err.message);
        throw err;
      }
      return buildSnapshot(req.demoSession!);
    });

    app.post("/api/v1/demo/reset", { preHandler: requireContext }, async (req) => {
      demo.reset(req.demoSession!);
      return buildSnapshot(req.demoSession!);
    });

    app.post("/api/v1/demo/advance", { preHandler: requireContext }, async (req, reply) => {
      const body = z.object({ seconds: z.union([z.literal(60), z.literal(300), z.literal(600)]) }).safeParse(req.body);
      if (!body.success) return apiError(reply, 400, "bad_request", "You can skip ahead 1, 5 or 10 minutes.");
      req.demoSession!.engine.skip(body.data.seconds);
      return buildSnapshot(req.demoSession!);
    });
  }

  if (config.waitlist.enabled) {
    app.post("/api/v1/waitlist", async (req, reply) => {
      if (!waitlistIpLimiter.take(req.ip) || !waitlistGlobalLimiter.take("global")) {
        return apiError(reply, 429, "rate_limited", "Too many signups right now. Please try again later.");
      }
      const body = (req.body ?? {}) as Record<string, unknown>;
      // Bounded source: explicit ?ref= value, else the referring host only.
      let source = typeof body.source === "string" ? cleanSource(body.source) : "";
      if (!source && typeof req.headers.referer === "string") {
        try {
          const host = new URL(req.headers.referer).host;
          if (host !== req.host) source = cleanSource(host);
        } catch {
          /* ignore */
        }
      }
      const result = waitlist.submit({ ...body, source });
      if (!result.ok) return reply.code(result.status).send({ error: "invalid", message: result.error, field: result.field ?? null });
      return { ok: true };
    });
  }

  // -------------------------------------------------------------------------
  // Onboard authentication
  // -------------------------------------------------------------------------

  if (auth) {
    app.get("/api/v1/auth/status", async (req) => ({ authenticated: auth.validate(req.cookies[AUTH_COOKIE]) !== null }));

    app.post("/api/v1/auth/login", async (req, reply) => {
      if (!loginLimiter.take(req.ip)) return apiError(reply, 429, "rate_limited", "Too many sign-in attempts. Wait 15 minutes.");
      const body = z.object({ password: z.string().min(1).max(1024) }).safeParse(req.body);
      if (!body.success || !verifyPassword(body.data.password, config.onboard.passwordHash!)) {
        return apiError(reply, 401, "invalid_credentials", "That password is not correct.");
      }
      setCookie(req, reply, AUTH_COOKIE, auth.create(), config.onboard.sessionHours * 3600, "strict");
      return { authenticated: true };
    });

    app.post("/api/v1/auth/logout", async (req, reply) => {
      auth.revoke(req.cookies[AUTH_COOKIE]);
      reply.clearCookie(AUTH_COOKIE, { path: "/" });
      return { authenticated: false };
    });
  }

  // -------------------------------------------------------------------------
  // Context-scoped read API (both modes)
  // -------------------------------------------------------------------------

  app.get("/api/v1/state", { preHandler: requireContext }, async (req) => buildSnapshot(req.vessel!));

  app.get("/api/v1/events", { preHandler: requireContext }, async (req) => {
    const q = z.object({ limit: z.coerce.number().int().min(1).max(500).default(100) }).safeParse(req.query);
    return { events: req.vessel!.store.recentEvents(q.success ? q.data.limit : 100) };
  });

  app.get("/api/v1/history", { preHandler: requireContext }, async (req): Promise<HistoryResponse> => {
    const q = z
      .object({
        minutes: z.coerce.number().int().min(5).max(60 * 26).default(60),
        ids: z.string().max(1000).optional(),
      })
      .safeParse(req.query);
    const minutes = q.success ? q.data.minutes : 60;
    const wanted = (q.success && q.data.ids ? q.data.ids.split(",") : [...MEASUREMENT_IDS]).filter((id): id is MeasurementId =>
      (MEASUREMENT_IDS as readonly string[]).includes(id),
    );
    const store = req.vessel!.store;
    const to = store.clock();
    const from = to - minutes * 60_000;
    const series: HistoryResponse["series"] = {};
    for (const id of wanted) if (store.isConfigured(id)) series[id] = store.history.points(id, from);
    return { from: new Date(from).toISOString(), to: new Date(to).toISOString(), sampleSec: store.history.sampleSec, series };
  });

  app.get("/api/v1/assistant/summary", { preHandler: requireContext }, async (req) => buildLocalSummary(req.vessel!));

  app.post("/api/v1/assistant/ask", { preHandler: requireContext }, async (req, reply) => {
    const body = AskRequestSchema.safeParse(req.body);
    if (!body.success) return apiError(reply, 400, "bad_request", "Please ask a question of up to 500 characters.");
    return assistant.ask(req.vessel!, body.data.question, req.ip);
  });

  // -------------------------------------------------------------------------
  // WebSocket: live snapshots for the caller's context only
  // -------------------------------------------------------------------------

  const socketsPerContext = new Map<string, number>();
  app.get(
    "/api/v1/ws",
    {
      websocket: true,
      preValidation: async (req, reply) => {
        if (!originAllowed(req, config)) return apiError(reply, 403, "forbidden_origin", "Cross-origin WebSocket rejected.");
        await requireContext(req, reply);
        if (reply.sent) return;
        if ((socketsPerContext.get(req.vessel!.key) ?? 0) >= 4) return apiError(reply, 429, "too_many_sockets", "Too many open connections.");
      },
    },
    (socket, req) => {
      const ctx = req.vessel!;
      socketsPerContext.set(ctx.key, (socketsPerContext.get(ctx.key) ?? 0) + 1);
      const send = (m: ServerMessage) => {
        if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(m));
      };
      let lastSent = 0;
      let pending: NodeJS.Timeout | null = null;
      const push = () => {
        if (pending) return;
        const wait = Math.max(0, lastSent + 1000 - Date.now());
        pending = setTimeout(() => {
          pending = null;
          lastSent = Date.now();
          // Pushes do not count as visitor activity; only requests do.
          if (demo && req.demoSession && !demo.get(req.demoSession.key, false)) {
            send({ type: "session_expired" });
            socket.close(4001, "session expired");
            return;
          }
          send({ type: "snapshot", data: buildSnapshot(req.demoSession ?? ctx) });
        }, wait);
      };
      const unsubscribe = req.demoSession ? req.demoSession.onChange(push) : ctx.store.subscribe(push);
      const heartbeat = setInterval(() => send({ type: "heartbeat", ts: new Date().toISOString() }), 10_000);
      push();
      const expiredListener = (key: string) => {
        if (key === ctx.key) {
          send({ type: "session_expired" });
          socket.close(4001, "session expired");
        }
      };
      demo?.onExpire.add(expiredListener);
      socket.on("message", () => {
        /* clients do not send data; ignore */
      });
      socket.on("close", () => {
        unsubscribe();
        clearInterval(heartbeat);
        if (pending) clearTimeout(pending);
        demo?.onExpire.delete(expiredListener);
        const n = (socketsPerContext.get(ctx.key) ?? 1) - 1;
        if (n <= 0) socketsPerContext.delete(ctx.key);
        else socketsPerContext.set(ctx.key, n);
      });
    },
  );

  // Unknown API routes → JSON 404 (and demo endpoints in onboard mode land here too).
  app.all("/api/*", async (_req, reply) => apiError(reply, 404, "not_found", "Not found."));

  // -------------------------------------------------------------------------
  // Static frontends (same origin, same port)
  // -------------------------------------------------------------------------

  if (local && journal) registerContentRoutes(app, { config, local, journal });

  registerStatic(app, config);

  // Background
  if (deps.startBackground !== false) {
    demo?.start();
    onboard?.start();
    newsletter?.start();
  }

  return {
    app,
    demo,
    onboard,
    assistant,
    waitlist,
    journal,
    newsletter,
    async close() {
      clearInterval(sweepTimer);
      await newsletter?.stop();
      demo?.stop();
      await onboard?.stop();
      await app.close();
    },
  };
}

function registerStatic(app: FastifyInstance, config: Config): void {
  const dir = config.staticDir;
  const siteDir = dir ? path.join(dir, "site") : null;
  const dashDir = dir ? path.join(dir, "dashboard") : null;
  const setHeaders = (res: FastifyReply, filePath: string) => {
    res.header("Cache-Control", /[\\/]assets[\\/]/.test(filePath) ? "public, max-age=31536000, immutable" : "no-cache");
  };
  const missing = (what: string) => async (_req: FastifyRequest, reply: FastifyReply) =>
    reply
      .code(503)
      .type("text/plain")
      .send(`The ${what} has not been built. Run "pnpm build" (or use the container image).`);

  if (config.mode === "demo") {
    if (dashDir && fs.existsSync(path.join(dashDir, "index.html"))) {
      app.register(fastifyStatic, { root: dashDir, prefix: "/demo/", decorateReply: false, setHeaders, redirect: true, index: "index.html" });
      app.get("/demo", async (_req, reply) => reply.redirect("/demo/", 301));
    } else {
      app.get("/demo", missing("dashboard"));
      app.get("/demo/*", missing("dashboard"));
    }
    if (siteDir && fs.existsSync(path.join(siteDir, "index.html"))) {
      app.register(fastifyStatic, { root: siteDir, prefix: "/", setHeaders, redirect: true, index: "index.html", wildcard: true });
      app.setNotFoundHandler((_req, reply) => reply.code(404).type("text/html").sendFile("404.html", siteDir));
    } else {
      app.get("/", missing("landing page"));
    }
  } else {
    if (dashDir && fs.existsSync(path.join(dashDir, "index.html"))) {
      app.register(fastifyStatic, { root: dashDir, prefix: "/", setHeaders, redirect: true, index: "index.html" });
      app.get("/demo", async (_req, reply) => reply.redirect("/", 302));
    } else {
      app.get("/", missing("dashboard"));
    }
  }
}
