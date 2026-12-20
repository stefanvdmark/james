/* eslint-disable @typescript-eslint/no-explicit-any */
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { ConfigSchema, resolveMapping, type Secrets } from "@james/marine/schema";
import { createJamesServer, type JamesServer } from "../src/app.js";
import { hashPassword } from "../src/auth.js";
import type { Logger } from "../src/adapters/common.js";
import { HomeAssistantNotifier } from "../src/notify/adapters.js";
import { close, listen, waitFor } from "./helpers.js";

const PASSWORD = "correct horse battery staple";
const HA_TOKEN = "ha-long-lived-token-SECRET-abcdef0123456789";
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

/** Mock Home Assistant REST API: records notify calls, answers with a settable status. */
class MockHA {
  calls: { path: string; auth?: string; body: any }[] = [];
  status = 200;
  server = http.createServer((req, res) => {
    let b = "";
    req.on("data", (c) => (b += c));
    req.on("end", () => {
      this.calls.push({ path: req.url ?? "", auth: req.headers.authorization, body: b ? JSON.parse(b) : null });
      res.writeHead(this.status, { "Content-Type": "application/json" }).end("[]");
    });
  });
  port = 0;
  async start() {
    this.port = await listen(this.server);
    cleanups.push(() => close(this.server));
    return this;
  }
}

function captureLogger() {
  const lines: string[] = [];
  const mk = (): Logger => {
    const write = (o: unknown, msg?: string) => lines.push(JSON.stringify(o) + " " + (msg ?? ""));
    return { info: write, warn: write, error: write, debug: write, child: () => mk() } as unknown as Logger;
  };
  return { log: mk(), lines };
}

async function start(over: Record<string, unknown> = {}, opts: { secrets?: Secrets; dataDir?: string; log?: Logger } = {}) {
  const dataDir = opts.dataDir ?? fs.mkdtempSync(path.join(os.tmpdir(), "james-ntest-"));
  const staticDir = fs.mkdtempSync(path.join(os.tmpdir(), "james-static-"));
  fs.writeFileSync(path.join(staticDir, "index.html"), "<!doctype html><title>James</title>");
  const config = ConfigSchema.parse({
    vessel: { name: "Test Vessel", id: "test-vessel" },
    signalk: { enabled: false },
    homeassistant: { enabled: false },
    vnc: { enabled: false },
    system: { services: [], internetProbe: null },
    ...over,
  });
  const james: JamesServer = createJamesServer({
    config,
    secrets: opts.secrets ?? { passwordHash: hashPassword(PASSWORD) },
    mapping: resolveMapping(config.mapping as object),
    configFile: "",
    secretsFile: "",
    dataDir,
    staticDir,
    warnings: [],
    log: opts.log ?? captureLogger().log,
    startMonitoring: false,
  });
  const port = await listen(james.server);
  const base = `http://127.0.0.1:${port}`;
  cleanups.push(() => james.close());
  const res = await fetch(`${base}/api/v1/session/login`, { method: "POST", headers: { "Content-Type": "application/json", Origin: base }, body: JSON.stringify({ password: PASSWORD }) });
  const cookie = res.headers.get("set-cookie")?.split(";")[0] ?? "";
  const get = async (p: string) => {
    const r = await fetch(base + p, { headers: { Cookie: cookie } });
    return { status: r.status, body: (await r.json()) as any, text: "" };
  };
  const post = async (p: string, body: unknown = {}) => {
    const r = await fetch(base + p, { method: "POST", headers: { Cookie: cookie, Origin: base, "Content-Type": "application/json" }, body: JSON.stringify(body) });
    return { status: r.status, body: (await r.json()) as any };
  };
  return { james, base, port, dataDir, cookie, get, post };
}

const haConfig = (port: number) => ({
  homeassistant: { enabled: false, url: `http://127.0.0.1:${port}` },
  notifications: { homeassistant: { enabled: true, recipients: [{ id: "skipper", label: "Skipper's phone", service: "mobile_app_skipper_iphone" }], timeoutSec: 2 } },
});
const haSecrets = (): Secrets => ({ passwordHash: hashPassword(PASSWORD), homeassistantToken: HA_TOKEN });

describe("Home Assistant notifier", () => {
  it("only calls notify.<configured service> with the server-side token", async () => {
    const ha = await new MockHA().start();
    const n = new HomeAssistantNotifier({ url: `http://127.0.0.1:${ha.port}/`, token: HA_TOKEN, enabled: true, recipients: [{ id: "a", label: "A", service: "mobile_app_a" }, { id: "evil", label: "x", service: "../../services/switch/turn_off" }], timeoutSec: 2, iosCriticalForCritical: false });
    const msg = { title: "T", message: "M", severity: "ALARM" as const, tag: "james-x", eventId: "e", createdAt: new Date().toISOString(), simulated: false, test: false, recovery: false };
    expect(await n.deliver(msg, "a")).toMatchObject({ ok: true, evidence: "accepted_by_channel" });
    expect(ha.calls[0]).toMatchObject({ path: "/api/services/notify/mobile_app_a", auth: `Bearer ${HA_TOKEN}` });
    expect(ha.calls[0]!.body).toMatchObject({ title: "T", message: "M", data: { tag: "james-x", push: { "interruption-level": "time-sensitive" } } });
    expect(await n.deliver(msg, "evil")).toMatchObject({ ok: false, retryable: false });
    expect(await n.deliver(msg, "nobody")).toMatchObject({ ok: false, retryable: false });
    expect(ha.calls).toHaveLength(1);
  });

  it("classifies failures: bad token and missing service are final, server errors and outages are retried", async () => {
    const ha = await new MockHA().start();
    const n = new HomeAssistantNotifier({ url: `http://127.0.0.1:${ha.port}`, token: HA_TOKEN, enabled: true, recipients: [{ id: "a", label: "A", service: "mobile_app_a" }], timeoutSec: 2, iosCriticalForCritical: true });
    const msg = { title: "T", message: "M", severity: "CRITICAL" as const, tag: "t", eventId: "e", createdAt: "", simulated: false, test: false, recovery: false };
    ha.status = 401;
    expect(await n.deliver(msg, "a")).toMatchObject({ ok: false, retryable: false });
    ha.status = 400;
    expect(await n.deliver(msg, "a")).toMatchObject({ ok: false, retryable: false, error: expect.stringMatching(/no service/) });
    ha.status = 502;
    expect(await n.deliver(msg, "a")).toMatchObject({ ok: false, retryable: true });
    expect(ha.calls.at(-1)!.body.data.push).toMatchObject({ "interruption-level": "critical", sound: { critical: 1 } });
    const off = new HomeAssistantNotifier({ url: "http://127.0.0.1:1", token: HA_TOKEN, enabled: true, recipients: [{ id: "a", label: "A", service: "mobile_app_a" }], timeoutSec: 1, iosCriticalForCritical: false });
    const r = await off.deliver(msg, "a");
    expect(r).toMatchObject({ ok: false, retryable: true });
    expect(JSON.stringify(r)).not.toContain(HA_TOKEN);
  });

  it("is unconfigured without a token or recipients", () => {
    const base = { url: "http://x", enabled: true, timeoutSec: 2, iosCriticalForCritical: false };
    expect(new HomeAssistantNotifier({ ...base, token: null, recipients: [{ id: "a", label: "A", service: "s" }] }).configured()).toBe(false);
    expect(new HomeAssistantNotifier({ ...base, token: "t", recipients: [] }).configured()).toBe(false);
  });
});

describe("notification and reliability API", () => {
  it("requires a session", async () => {
    const { base } = await start();
    for (const p of ["/api/v1/reliability", "/api/v1/reliability/history?range=24h", "/api/v1/notifications", "/api/v1/events", "/api/v1/notifications/channels"]) {
      expect((await fetch(base + p)).status, p).toBe(401);
    }
    expect((await fetch(base + "/api/v1/notifications/test", { method: "POST", headers: { Origin: base, "Content-Type": "application/json" }, body: "{}" })).status).toBe(401);
  });

  it("serves an overview that says unknown before any check, and history ranges", async () => {
    const { get } = await start();
    const o = await get("/api/v1/reliability");
    expect(o.status).toBe(200);
    expect(o.body.overall.level).toBe("unknown");
    expect(o.body.heartbeat.state).toBe("not_configured");
    expect(o.body.backup.configured).toBe(false);
    for (const range of ["24h", "7d", "30d"]) {
      const h = await get(`/api/v1/reliability/history?range=${range}`);
      expect(h.status).toBe(200);
      expect(h.body.range).toBe(range);
    }
    expect((await get("/api/v1/reliability/history?range=1y")).status).toBe(400);
    expect((await get("/api/v1/reliability/overhead")).body).toHaveProperty("historyMemoryBytes");
  });

  it("delivers a test notification through Home Assistant and reports what HA accepted", async () => {
    const ha = await new MockHA().start();
    const s = await start(haConfig(ha.port), { secrets: haSecrets() });
    const ch = await s.get("/api/v1/notifications/channels");
    const haCh = ch.body.channels.find((c: any) => c.id === "homeassistant");
    expect(haCh).toMatchObject({ implemented: true, configured: true, recipients: [{ id: "skipper", label: "Skipper's phone" }] });
    expect(JSON.stringify(ch.body)).not.toContain(HA_TOKEN);
    const r = await s.post("/api/v1/notifications/test", { severity: "WARNING", channel: "homeassistant", recipient: "skipper", message: "Hello from the test" });
    expect(r.status).toBe(200);
    const d = r.body.deliveries.find((x: any) => x.channel === "homeassistant");
    expect(d).toMatchObject({ status: "submitted", evidence: "accepted_by_channel", recipient: "skipper" });
    expect(r.body.deliveries.find((x: any) => x.channel === "in_app")).toMatchObject({ status: "delivered" });
    expect(ha.calls).toHaveLength(1);
    expect(ha.calls[0]!.path).toBe("/api/services/notify/mobile_app_skipper_iphone");
    expect(ha.calls[0]!.body.title).toMatch(/^\[TEST\]/);
    expect(JSON.stringify(r.body)).not.toContain(HA_TOKEN);
    // It shows in the bell.
    const list = await s.get("/api/v1/notifications");
    expect(list.body.events[0]).toMatchObject({ type: "test.notification", test: true });
    expect(list.body.summary.unread).toBe(1);
    expect((await s.post("/api/v1/notifications/test", { channel: "homeassistant", recipient: "stranger" })).status).toBe(400);
  });

  it("queues a retry, not a false success, when Home Assistant is offline", async () => {
    const { log, lines } = captureLogger();
    const s = await start(haConfig(1), { secrets: haSecrets(), log });
    const r = await s.post("/api/v1/notifications/test", { severity: "ALARM", channel: "homeassistant" });
    const d = r.body.deliveries.find((x: any) => x.channel === "homeassistant");
    expect(d.status).toBe("retrying");
    expect(d.evidence).toBe("none");
    expect(d.error).toMatch(/not reachable/);
    expect(d.nextAttemptAt).not.toBeNull();
    expect(lines.join("\n")).not.toContain(HA_TOKEN);
  });

  it("acknowledges, reads and refuses to dismiss an active alarm", async () => {
    const s = await start();
    const sim = await s.post("/api/v1/notifications/simulate", { kind: "anchor_alarm" });
    expect(sim.status).toBe(200);
    const alarm = sim.body.events[0];
    expect(alarm).toMatchObject({ simulated: true, active: true, severity: "ALARM" });
    expect(alarm.title).toMatch(/^Simulated:/);
    expect((await s.post(`/api/v1/notifications/${alarm.id}/dismiss`)).status).toBe(409);
    const ack = await s.post(`/api/v1/notifications/${alarm.id}/ack`);
    expect(ack.body.event).toMatchObject({ active: true });
    expect(ack.body.event.acknowledgedAt).not.toBeNull();
    const rec = await s.post("/api/v1/notifications/simulate", { kind: "system_recovery" });
    expect(rec.status).toBe(200);
    const after = await s.get("/api/v1/notifications?state=resolved");
    expect(after.body.events.find((e: any) => e.id === alarm.id)).toMatchObject({ active: false, resolution: "cleared" });
    expect((await s.post(`/api/v1/notifications/${alarm.id}/dismiss`)).status).toBe(200);
    expect((await s.post("/api/v1/notifications/simulate", { kind: "self_destruct" })).status).toBe(400);
  });

  it("never pushes a simulation to Home Assistant unless asked, and labels it when it does", async () => {
    const ha = await new MockHA().start();
    const cfg = haConfig(ha.port);
    const s = await start({ ...cfg, notifications: { ...cfg.notifications, defaults: { channels: ["homeassistant"] } } }, { secrets: haSecrets() });
    await s.post("/api/v1/notifications/simulate", { kind: "service_failure" });
    await new Promise((r) => setTimeout(r, 200));
    expect(ha.calls).toHaveLength(0);
    await s.post("/api/v1/notifications/simulate", { kind: "low_battery", deliver: true });
    await waitFor(() => ha.calls.length > 0);
    expect(ha.calls[0]!.body.title).toMatch(/^\[SIMULATION\]/);
    // Simulations do not make the real overview unhealthy.
    expect((await s.get("/api/v1/reliability")).body.overall.level).not.toBe("unhealthy");
  });

  it("keeps notification history across a restart", async () => {
    const a = await start();
    await a.post("/api/v1/notifications/test", { severity: "INFO" });
    await a.post("/api/v1/notifications/simulate", { kind: "internet_interruption" });
    await a.james.close();
    cleanups.length = 0;
    const b = await start({}, { dataDir: a.dataDir });
    const list = await b.get("/api/v1/notifications?limit=50");
    expect(list.body.events.map((e: any) => e.type)).toEqual(expect.arrayContaining(["test.notification", "connectivity.internet_lost"]));
    expect(list.body.summary.activeAlarms).toBe(1);
  });

  it("pushes the bell summary over the stream", async () => {
    const s = await start();
    const ws = new WebSocket(`ws://127.0.0.1:${s.port}/api/v1/stream`, { headers: { Cookie: s.cookie, Origin: s.base } });
    cleanups.push(() => ws.close());
    const msgs: any[] = [];
    ws.on("message", (d) => msgs.push(JSON.parse(d.toString())));
    await waitFor(() => msgs.some((m) => m.type === "notifications"));
    expect(msgs.find((m) => m.type === "notifications").summary.unread).toBe(0);
    await s.post("/api/v1/notifications/test", {});
    await waitFor(() => msgs.some((m) => m.type === "notifications" && m.summary.unread === 1));
  });
});
