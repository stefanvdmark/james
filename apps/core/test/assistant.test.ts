import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { WAITLIST_CONSENT_VERSION } from "@james/shared";
import { buildApp, type JamesApp } from "../src/app.js";
import { openDatabase, openMemoryDatabase } from "../src/db/database.js";
import { AssistantService } from "../src/assistant/service.js";
import { AnthropicProvider } from "../src/assistant/anthropic.js";
import { ProviderFailure, type AssistantProvider, type ProviderRequest } from "../src/assistant/provider.js";
import { ReferenceIndex } from "../src/assistant/retrieval.js";
import { validateCitations } from "../src/assistant/context.js";
import { FIXTURES, json, testConfig } from "./helpers.js";

class FakeProvider implements AssistantProvider {
  readonly name = "fake";
  readonly model = "fake-model";
  requests: ProviderRequest[] = [];
  constructor(private readonly reply: (req: ProviderRequest) => Promise<string> | string = () => "All good [S1].") {}
  async generate(req: ProviderRequest) {
    this.requests.push(req);
    const text = await this.reply(req);
    return { text, inputTokens: 100, outputTokens: 20, refused: false, model: this.model };
  }
}

const apps: JamesApp[] = [];
afterEach(async () => {
  while (apps.length) await apps.pop()!.close();
});

async function demo(provider: AssistantProvider | null, env: Record<string, string> = {}) {
  const config = testConfig(env);
  const james = await buildApp({ config, db: openDatabase(config.dataDir), startBackground: false, provider });
  apps.push(james);
  const session = async () => {
    const res = await james.app.inject({ method: "POST", url: "/api/v1/demo/session", headers: json, payload: {} });
    return String(res.headers["set-cookie"]).split(";")[0]!;
  };
  const ask = (cookie: string, question: string) =>
    james.app.inject({ method: "POST", url: "/api/v1/assistant/ask", headers: { ...json, cookie }, payload: { question } });
  return { james, session, ask };
}

const lastContext = (p: FakeProvider) => p.requests[p.requests.length - 1]!.messages.at(-1)!.content;

describe("assistant", () => {
  it("builds context from the caller's own session only and never includes waiting-list data", async () => {
    const provider = new FakeProvider();
    const { james, session, ask } = await demo(provider);
    await james.app.inject({
      method: "POST",
      url: "/api/v1/waitlist",
      headers: json,
      payload: { email: "secret.sailor@example.com", consentUpdates: true, consentVersion: WAITLIST_CONSENT_VERSION },
    });
    const a = await session();
    const b = await session();
    await james.app.inject({ method: "POST", url: "/api/v1/demo/action", headers: { ...json, cookie: a }, payload: { action: "disconnect_shore" } });

    const ra = await ask(a, "What changed when shore power disappeared?");
    expect(ra.json().mode).toBe("ai");
    const ctxA = lastContext(provider);
    expect(ctxA).toContain("Shore power disconnected");
    expect(ctxA).toContain("SIMULATED");
    expect(ctxA).toMatch(/House battery current .*→/); // before → after readings
    expect(ctxA).toContain("reference_note");

    await ask(b, "What changed when shore power disappeared?");
    const ctxB = lastContext(provider);
    expect(ctxB).not.toContain("Shore power disconnected");
    for (const ctx of [ctxA, ctxB]) {
      expect(ctx).not.toContain("secret.sailor");
      expect(ctx).not.toContain("james_demo");
    }
    expect(provider.requests[0]!.system).toContain("cite the supporting source ids");
  });

  it("keeps only citations that refer to supplied sources", () => {
    const sources = new Map([
      ["S1", { id: "S1", kind: "measurement" as const, label: "Battery", detail: "" }],
      ["S3", { id: "S3", kind: "event" as const, label: "Shore lost", detail: "" }],
    ]);
    const r = validateCitations("Battery is low [S1]. Shore lost [S3, S998]. Made up [S999]. Weird [S1; drop].", sources);
    expect(r.citations.map((c) => c.id)).toEqual(["S1", "S3"]);
    expect(r.removed).toBe(3);
    expect(r.text).toBe("Battery is low [S1]. Shore lost [S3]. Made up. Weird.");
  });

  it("returns validated citations through the API", async () => {
    const provider = new FakeProvider(() => "Shore power was lost [S2, S500].\n- Suggestion: check the pedestal [S77777]");
    const { session, ask } = await demo(provider);
    const res = (await ask(await session(), "What needs my attention?")).json();
    expect(res.mode).toBe("ai");
    expect(res.citations.map((c: { id: string }) => c.id)).toEqual(["S2"]);
    expect(res.removedCitations).toBe(2);
    expect(res.text).not.toContain("S500");
  });

  it("works without a provider: AI unavailable, local summary available", async () => {
    const { james, session, ask } = await demo(null);
    const cookie = await session();
    expect((await ask(cookie, "hi")).json()).toMatchObject({ mode: "unavailable", code: "not_configured" });
    const cfg = (await james.app.inject({ url: "/api/v1/config" })).json();
    expect(cfg.ai).toMatchObject({ available: false });
    const summary = (await james.app.inject({ url: "/api/v1/assistant/summary", headers: { cookie } })).json();
    expect(summary).toMatchObject({ mode: "local", title: "Local status summary" });
    expect(summary.readings.length).toBeGreaterThan(3);
  });

  it("honours the operator disable switch", async () => {
    const provider = new FakeProvider();
    const { session, ask } = await demo(provider, { JAMES_AI_ENABLED: "false" });
    expect((await ask(await session(), "hi")).json()).toMatchObject({ mode: "unavailable", code: "disabled" });
    expect(provider.requests).toHaveLength(0);
  });

  it("times out slow providers without affecting monitoring", async () => {
    const provider = new FakeProvider(() => new Promise(() => {}));
    const { james, session, ask } = await demo(provider, { JAMES_AI_TIMEOUT_MS: "1000" });
    const cookie = await session();
    const res = await ask(cookie, "hello?");
    expect(res.json()).toMatchObject({ mode: "unavailable", code: "timeout" });
    expect((await james.app.inject({ url: "/api/v1/state", headers: { cookie } })).statusCode).toBe(200);
  });

  it("enforces a persistent global daily cap", async () => {
    const config = testConfig({ JAMES_AI_DAILY_CAP: "2" });
    const db = openDatabase(config.dataDir);
    const provider = new FakeProvider();
    const index = ReferenceIndex.fromDirectory(path.join(FIXTURES, "docs"));
    const log = { warn() {}, info() {} };
    const svc = new AssistantService(config.ai, db, index, provider, log);
    const { DemoSessionManager } = await import("../src/demo/sessions.js");
    const { loadDemoFixtures } = await import("../src/adapters/simulator/scenarios.js");
    const m = new DemoSessionManager({ config, fixtures: loadDemoFixtures(FIXTURES) });
    const s1 = m.create("1.1.1.1");
    const s2 = m.create("1.1.1.2");
    expect((await svc.ask(s1, "a", "1.1.1.1")).mode).toBe("ai");
    expect((await svc.ask(s2, "b", "1.1.1.2")).mode).toBe("ai");
    expect(await svc.ask(s2, "c", "1.1.1.3")).toMatchObject({ code: "daily_cap" });
    // A restart (new service, same database) keeps the count.
    const svc2 = new AssistantService(config.ai, db, index, provider, log);
    expect(await svc2.ask(s1, "d", "1.1.1.4")).toMatchObject({ code: "daily_cap" });
    expect(svc2.status().available).toBe(false);
    expect(provider.requests).toHaveLength(2);
    m.stop();
  });

  it("limits per session, per IP and concurrency", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    const slow = new FakeProvider(async () => {
      await gate;
      return "ok";
    });
    const { session, ask } = await demo(slow, { JAMES_AI_MAX_CONCURRENCY: "1", JAMES_AI_SESSION_LIMIT_PER_HOUR: "2" });
    const cookie = await session();
    const first = ask(cookie, "one");
    await new Promise((r) => setTimeout(r, 50));
    expect((await ask(await session(), "two")).json()).toMatchObject({ code: "busy" });
    release();
    expect((await first).json().mode).toBe("ai");
    expect((await ask(cookie, "three")).json().mode).toBe("ai");
    expect((await ask(cookie, "four")).json()).toMatchObject({ code: "rate_limited" });
  });

  it("rejects oversized questions", async () => {
    const { session, ask } = await demo(new FakeProvider());
    expect((await ask(await session(), "x".repeat(501))).statusCode).toBe(400);
  });
});

describe("retrieval", () => {
  const index = ReferenceIndex.fromDirectory(path.join(FIXTURES, "docs"));
  it("finds relevant passages for the example questions", () => {
    expect(index.search("What changed when shore power disappeared?")[0]!.passage.docId).toMatch(/energy-system|shore-power/);
    expect(index.search("Why is this sensor reading unavailable?")[0]!.passage.docId).toBe("sensors-and-freshness");
    expect(index.search("anchor alarm drag radius")[0]!.passage.docId).toBe("anchor-watch");
    expect(index.search("the of and")).toEqual([]);
  });
});

describe("Anthropic provider (mock API server)", () => {
  async function mockApi(handler: (body: Record<string, unknown>, headers: http.IncomingHttpHeaders) => { status: number; body: unknown }) {
    const seen: { body: Record<string, unknown>; headers: http.IncomingHttpHeaders }[] = [];
    const server = http.createServer((req, res) => {
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", () => {
        const body = JSON.parse(raw) as Record<string, unknown>;
        seen.push({ body, headers: req.headers });
        const out = handler(body, req.headers);
        res.writeHead(out.status, { "content-type": "application/json", "request-id": "req_test" }).end(JSON.stringify(out.body));
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen, close: () => new Promise<void>((r) => server.close(() => r())) };
  }

  const okMessage = {
    id: "msg_1",
    type: "message",
    role: "assistant",
    model: "claude-opus-5-5",
    content: [{ type: "text", text: "Shore power was lost [S3]." }],
    stop_reason: "end_turn",
    stop_sequence: null,
    usage: { input_tokens: 1234, output_tokens: 56 },
  };

  it("sends a bounded, server-side request with effort and fallbacks, and parses the answer", async () => {
    const api = await mockApi(() => ({ status: 200, body: okMessage }));
    try {
      const p = new AnthropicProvider({ apiKey: "sk-ant-test", model: "claude-opus-5-5", effort: "low", fallbacks: "default", timeoutMs: 5000, baseUrl: api.url });
      const r = await p.generate({ system: "sys", messages: [{ role: "user", content: "q" }], maxOutputTokens: 900, signal: new AbortController().signal });
      expect(r).toMatchObject({ text: "Shore power was lost [S3].", inputTokens: 1234, outputTokens: 56, refused: false });
      const { body, headers } = api.seen[0]!;
      expect(body).toMatchObject({ model: "claude-opus-5-5", max_tokens: 900, system: "sys", output_config: { effort: "low" }, fallbacks: "default" });
      expect(body).not.toHaveProperty("tools");
      // This SDK release sends the API key as a bearer token.
      expect(headers.authorization).toBe("Bearer sk-ant-test");
      expect(String(headers["anthropic-beta"])).toContain("server-side-fallback-2026-07-01");
    } finally {
      await api.close();
    }
  });

  it("maps refusals and API errors to safe categories", async () => {
    let mode: "refusal" | "401" | "429" = "refusal";
    const api = await mockApi(() =>
      mode === "refusal"
        ? { status: 200, body: { ...okMessage, content: [], stop_reason: "refusal" } }
        : { status: Number(mode), body: { type: "error", error: { type: mode === "401" ? "authentication_error" : "rate_limit_error", message: "x" } } },
    );
    try {
      const p = new AnthropicProvider({ apiKey: "sk-ant-test", model: "claude-opus-5-5", effort: "low", fallbacks: "off", timeoutMs: 5000, baseUrl: api.url });
      const req = { system: "s", messages: [{ role: "user" as const, content: "q" }], maxOutputTokens: 100, signal: new AbortController().signal };
      expect((await p.generate(req)).refused).toBe(true);
      expect(api.seen[0]!.headers["anthropic-beta"]).toBeUndefined();
      mode = "401";
      await expect(p.generate(req)).rejects.toMatchObject({ category: "auth" });
      mode = "429";
      const err = await p.generate(req).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ProviderFailure);
      expect((err as ProviderFailure).category).toBe("rate_limited");
      expect(String((err as Error).message)).not.toContain("sk-ant-test");
    } finally {
      await api.close();
    }
  });

  it("end to end: the service answers through the real SDK against the mock API", async () => {
    const api = await mockApi(() => ({ status: 200, body: okMessage }));
    try {
      const provider = new AnthropicProvider({ apiKey: "sk-ant-test", model: "claude-opus-5-5", effort: "low", fallbacks: "default", timeoutMs: 5000, baseUrl: api.url });
      const config = testConfig();
      const svc = new AssistantService(config.ai, openMemoryDatabase(), ReferenceIndex.fromDirectory(path.join(FIXTURES, "docs")), provider, { warn() {}, info() {} });
      const { DemoSessionManager } = await import("../src/demo/sessions.js");
      const { loadDemoFixtures } = await import("../src/adapters/simulator/scenarios.js");
      const m = new DemoSessionManager({ config, fixtures: loadDemoFixtures(FIXTURES) });
      const s = m.create("1.1.1.1");
      const ans = await svc.ask(s, "What needs my attention?", "1.1.1.1");
      expect(ans).toMatchObject({ mode: "ai", model: "claude-opus-5-5", citations: [{ id: "S3" }] });
      const sent = JSON.stringify(api.seen[0]!.body);
      expect(sent.length).toBeLessThan(config.ai.maxContextChars + 6000);
      expect(s.conversation).toHaveLength(1);
      m.stop();
    } finally {
      await api.close();
    }
  });
});
