import path from "node:path";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { buildApp, type JamesApp } from "../src/app.js";
import { SCHEMA_VERSION, openDatabase } from "../src/db/database.js";
import { hashPassword } from "../src/onboard/auth.js";
import { ConfigError } from "../src/config.js";
import { MockSignalK, setNode } from "./mocks.js";
import { ROOT, json, testConfig, tmpDir, waitFor } from "./helpers.js";

const apps: JamesApp[] = [];
afterEach(async () => {
  while (apps.length) await apps.pop()!.close();
});

async function demoApp(env: Record<string, string> = {}) {
  const config = testConfig(env);
  const james = await buildApp({ config, db: openDatabase(config.dataDir), startBackground: false, provider: null });
  apps.push(james);
  return james;
}

function cookieFrom(res: { headers: Record<string, unknown> }): string {
  const raw = res.headers["set-cookie"];
  const first = Array.isArray(raw) ? raw[0] : String(raw);
  return first.split(";")[0]!;
}

async function newSession(james: JamesApp): Promise<string> {
  const res = await james.app.inject({ method: "POST", url: "/api/v1/demo/session", headers: json, payload: {} });
  expect(res.statusCode).toBe(200);
  const setCookie = String(res.headers["set-cookie"]);
  expect(setCookie).toMatch(/HttpOnly/);
  expect(setCookie).toMatch(/SameSite=Lax/);
  return cookieFrom(res);
}

describe("demo HTTP API", () => {
  it("scopes state to the session cookie: two visitors never affect each other", async () => {
    const james = await demoApp();
    const a = await newSession(james);
    const b = await newSession(james);
    expect(a).not.toBe(b);

    const act = await james.app.inject({ method: "POST", url: "/api/v1/demo/action", headers: { ...json, cookie: a }, payload: { action: "disconnect_shore" } });
    expect(act.statusCode).toBe(200);

    const sa = (await james.app.inject({ url: "/api/v1/state", headers: { cookie: a } })).json();
    const sb = (await james.app.inject({ url: "/api/v1/state", headers: { cookie: b } })).json();
    expect(sa.measurements["energy.shore.connected"].value).toBe(false);
    expect(sb.measurements["energy.shore.connected"].value).toBe(true);
    expect(sa.events.some((e: { kind: string }) => e.kind === "shore_power_lost")).toBe(true);
    expect(sb.events).toHaveLength(0);
    expect(sa.simulated).toBe(true);
  });

  it("requires a session, rejects forged sessions and bad input", async () => {
    const james = await demoApp();
    expect((await james.app.inject({ url: "/api/v1/state" })).statusCode).toBe(401);
    expect((await james.app.inject({ url: "/api/v1/state", headers: { cookie: "james_demo=forged" } })).statusCode).toBe(401);
    const a = await newSession(james);
    const bad = await james.app.inject({ method: "POST", url: "/api/v1/demo/action", headers: { ...json, cookie: a }, payload: { action: "rm -rf" } });
    expect(bad.statusCode).toBe(400);
    const wrong = await james.app.inject({ method: "POST", url: "/api/v1/demo/action", headers: { ...json, cookie: a }, payload: { action: "simulate_anchor_drag" } });
    expect(wrong.statusCode).toBe(409);
    const skip = await james.app.inject({ method: "POST", url: "/api/v1/demo/advance", headers: { ...json, cookie: a }, payload: { seconds: 99999 } });
    expect(skip.statusCode).toBe(400);
  });

  it("enforces origin checks on state-changing requests", async () => {
    const james = await demoApp();
    const noOrigin = await james.app.inject({ method: "POST", url: "/api/v1/demo/session", headers: { "content-type": "application/json" }, payload: {} });
    expect(noOrigin.statusCode).toBe(403);
    const evil = await james.app.inject({
      method: "POST",
      url: "/api/v1/demo/session",
      headers: { "content-type": "application/json", origin: "https://evil.example" },
      payload: {},
    });
    expect(evil.statusCode).toBe(403);
  });

  it("serves health, readiness and security headers", async () => {
    const james = await demoApp();
    const h = await james.app.inject({ url: "/api/v1/health" });
    expect(h.json()).toMatchObject({ status: "ok", mode: "demo" });
    const r = await james.app.inject({ url: "/api/v1/health/ready" });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ status: "ready", database: "ok", schemaVersion: SCHEMA_VERSION, journal: "not_configured", newsletter: "local" });
    expect(h.headers["content-security-policy"]).toContain("default-src 'self'");
    expect(h.headers["x-frame-options"]).toBe("DENY");
    const cfg = (await james.app.inject({ url: "/api/v1/config" })).json();
    expect(cfg).toMatchObject({ mode: "demo", readOnly: true, waitlistEnabled: true, ai: { available: false } });
    expect(JSON.stringify(cfg)).not.toMatch(/sk-ant|api_key|token/i);
  });

  it("streams only the caller's own session over WebSocket and checks origin", async () => {
    const james = await demoApp();
    await james.app.listen({ port: 0, host: "127.0.0.1" });
    const port = (james.app.server.address() as AddressInfo).port;
    const a = await newSession(james);
    const b = await newSession(james);
    await james.app.inject({ method: "POST", url: "/api/v1/demo/action", headers: { ...json, cookie: a }, payload: { action: "disconnect_shore" } });

    const open = (cookie: string | null, origin = `http://127.0.0.1:${port}`) =>
      new Promise<{ code: number; first?: { type: string; data?: { measurements: Record<string, { value: unknown }> } } }>((resolve) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/api/v1/ws`, { headers: { origin, ...(cookie ? { cookie } : {}) } });
        ws.on("message", (d) => {
          resolve({ code: 101, first: JSON.parse(d.toString()) });
          ws.close();
        });
        ws.on("unexpected-response", (_req, res) => resolve({ code: res.statusCode ?? 0 }));
        ws.on("error", () => {});
      });

    const ra = await open(a);
    const rb = await open(b);
    expect(ra.first?.type).toBe("snapshot");
    expect(ra.first?.data?.measurements["energy.shore.connected"]!.value).toBe(false);
    expect(rb.first?.data?.measurements["energy.shore.connected"]!.value).toBe(true);
    expect((await open(null)).code).toBe(401);
    expect((await open(a, "https://evil.example")).code).toBe(403);
  });
});

describe("onboard mode", () => {
  const profileFile = path.join(ROOT, "deploy/onboard/vessel.example.json");

  it("refuses to start without an onboard password", () => {
    expect(() => testConfig({ JAMES_MODE: "onboard", JAMES_VESSEL_PROFILE_FILE: profileFile })).toThrow(ConfigError);
  });

  async function onboardApp(extra: Record<string, string> = {}) {
    const config = testConfig({
      JAMES_MODE: "onboard",
      JAMES_VESSEL_PROFILE_FILE: profileFile,
      JAMES_ONBOARD_PASSWORD_HASH: hashPassword("correct horse battery"),
      ...extra,
    });
    const james = await buildApp({ config, db: openDatabase(config.dataDir), startBackground: true });
    apps.push(james);
    return james;
  }

  async function login(james: JamesApp): Promise<string> {
    const res = await james.app.inject({ method: "POST", url: "/api/v1/auth/login", headers: json, payload: { password: "correct horse battery" } });
    expect(res.statusCode).toBe(200);
    expect(String(res.headers["set-cookie"])).toMatch(/SameSite=Strict/);
    return cookieFrom(res);
  }

  it("disables demo, signup and simulator endpoints and protects private endpoints", async () => {
    const james = await onboardApp();
    for (const url of ["/api/v1/demo/session", "/api/v1/demo/action", "/api/v1/demo/reset", "/api/v1/waitlist"]) {
      const res = await james.app.inject({ method: "POST", url, headers: json, payload: {} });
      expect(res.statusCode, url).toBe(404);
    }
    expect((await james.app.inject({ url: "/api/v1/demo/preview" })).statusCode).toBe(404);
    for (const url of ["/api/v1/state", "/api/v1/events", "/api/v1/history", "/api/v1/assistant/summary"]) {
      expect((await james.app.inject({ url })).statusCode, url).toBe(401);
    }
    expect((await james.app.inject({ method: "POST", url: "/api/v1/assistant/ask", headers: json, payload: { question: "hi" } })).statusCode).toBe(401);
    const wrong = await james.app.inject({ method: "POST", url: "/api/v1/auth/login", headers: json, payload: { password: "nope" } });
    expect(wrong.statusCode).toBe(401);

    const cookie = await login(james);
    const state = await james.app.inject({ url: "/api/v1/state", headers: { cookie } });
    expect(state.statusCode).toBe(200);
    const s = state.json();
    // No adapters configured: readings are missing — never silently simulated.
    expect(s.simulated).toBe(false);
    expect(s.scenario).toBeNull();
    expect(Object.values(s.measurements).every((m) => (m as { quality: string }).quality === "missing")).toBe(true);
    const cfg = (await james.app.inject({ url: "/api/v1/config" })).json();
    expect(cfg).toMatchObject({ mode: "onboard", waitlistEnabled: false, demo: null });

    const out = await james.app.inject({ method: "POST", url: "/api/v1/auth/logout", headers: { ...json, cookie }, payload: {} });
    expect(out.statusCode).toBe(200);
    expect((await james.app.inject({ url: "/api/v1/state", headers: { cookie } })).statusCode).toBe(401);
  });

  it("shows onboard data from Signal K and keeps working while the AI provider is unreachable", async () => {
    const sk = new MockSignalK();
    const skUrl = await sk.start();
    const ts = new Date().toISOString();
    setNode(sk.model, "electrical.batteries.house.capacity.stateOfCharge", { value: 0.64, timestamp: ts });
    setNode(sk.model, "electrical.ac.shore.connected", { value: true, timestamp: ts });
    const dir = tmpDir();
    const mappingFile = path.join(dir, "mapping.json");
    fs.writeFileSync(
      mappingFile,
      JSON.stringify({
        signalk: {
          measurements: {
            "energy.battery.house.soc": { path: "electrical.batteries.house.capacity.stateOfCharge" },
            "energy.shore.connected": { path: "electrical.ac.shore.connected", transform: "boolean" },
          },
        },
      }),
    );
    // A closed local port stands in for a blocked cloud provider; the local network still works.
    const james = await onboardApp({
      JAMES_SIGNALK_URL: skUrl,
      JAMES_MAPPING_FILE: mappingFile,
      ANTHROPIC_API_KEY: "sk-test-not-a-real-key",
      JAMES_AI_BASE_URL: "http://127.0.0.1:9",
      JAMES_AI_TIMEOUT_MS: "3000",
    });
    try {
      const cookie = await login(james);
      await waitFor(() => james.onboard!.store.measurement("energy.battery.house.soc").quality === "ok");

      const ask = await james.app.inject({ method: "POST", url: "/api/v1/assistant/ask", headers: { ...json, cookie }, payload: { question: "How is the battery?" } });
      expect(ask.statusCode).toBe(200);
      expect(ask.json()).toMatchObject({ mode: "unavailable" });
      expect(["provider_error", "timeout"]).toContain(ask.json().code);

      // Local data and events continue.
      sk.delta("electrical.ac.shore.connected", false);
      await waitFor(() => james.onboard!.store.recentEvents().some((e) => e.kind === "shore_power_lost"));
      const s = (await james.app.inject({ url: "/api/v1/state", headers: { cookie } })).json();
      expect(s.measurements["energy.battery.house.soc"]).toMatchObject({ value: 0.64, quality: "ok" });
      expect(s.events[0].simulated).toBe(false);
      const summary = (await james.app.inject({ url: "/api/v1/assistant/summary", headers: { cookie } })).json();
      expect(summary).toMatchObject({ mode: "local", title: "Local status summary" });
    } finally {
      await sk.stop();
    }
  });

  it("persists onboard events across restarts with bounded retention", async () => {
    const dataDir = tmpDir();
    const env = { JAMES_DATA_DIR: dataDir, JAMES_EVENT_RETENTION_COUNT: "3" };
    const first = await onboardApp(env);
    for (let i = 0; i < 5; i++) {
      first.onboard!.store.addEvent({ kind: "scenario", severity: "info", title: `e${i}`, detail: "", source: { adapter: "x", ref: "y" }, measurementIds: [] });
    }
    first.onboard!.pruneEvents();
    await apps.pop()!.close();
    const second = await onboardApp(env);
    expect(second.onboard!.store.recentEvents(10).map((e) => e.title)).toEqual(["e4", "e3", "e2"]);
  });
});
