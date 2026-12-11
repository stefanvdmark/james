/* eslint-disable @typescript-eslint/no-explicit-any */
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { ConfigSchema, resolveMapping, type Secrets } from "@james/marine/schema";
import { fromWire, type StreamMessage } from "@james/marine";
import { createJamesServer, type JamesServer } from "../src/app.js";
import { hashPassword } from "../src/auth.js";
import { silentLogger } from "../src/adapters/common.js";
import { listen, MockSignalK, waitFor } from "./helpers.js";

const PASSWORD = "correct horse battery staple";
let james: JamesServer | null = null;
let sk: MockSignalK | null = null;
let echo: net.Server | null = null;
afterEach(async () => {
  await james?.close();
  james = null;
  await sk?.stop();
  sk = null;
  echo?.close();
  echo = null;
});

async function start(over: Record<string, unknown> = {}, secrets: Secrets = { passwordHash: hashPassword(PASSWORD) }) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "james-test-"));
  const staticDir = fs.mkdtempSync(path.join(os.tmpdir(), "james-static-"));
  fs.writeFileSync(path.join(staticDir, "index.html"), "<!doctype html><title>James</title>");
  fs.mkdirSync(path.join(staticDir, "assets"));
  fs.writeFileSync(path.join(staticDir, "assets", "app.js"), "console.log(1)");
  const config = ConfigSchema.parse({
    vessel: { name: "Test Vessel" },
    signalk: { enabled: false },
    homeassistant: { enabled: false },
    vnc: { enabled: false },
    system: { services: [], internetProbe: null },
    apps: [{ id: "freeboard-sk", name: "Freeboard-SK", description: "Chart plotter", icon: "map", category: "navigation", tier: "everyday", launch: { type: "url", url: "http://{hostname}:3000/@signalk/freeboard-sk/" }, embed: "iframe" }],
    ...over,
  });
  const mapping = resolveMapping(config.mapping as object);
  james = createJamesServer({ config, secrets, mapping, configFile: "", secretsFile: "", dataDir, staticDir, warnings: [], log: silentLogger });
  const port = await listen(james.server);
  const base = `http://127.0.0.1:${port}`;
  return { base, port, dataDir, origin: base };
}

const login = async (base: string, password = PASSWORD) => {
  const res = await fetch(`${base}/api/v1/session/login`, { method: "POST", headers: { "Content-Type": "application/json", Origin: base }, body: JSON.stringify({ password }) });
  const cookie = res.headers.get("set-cookie")?.split(";")[0] ?? "";
  return { res, cookie };
};

describe("HTTP API", () => {
  it("requires a session for everything but health and login", async () => {
    const { base } = await start();
    expect((await fetch(`${base}/api/v1/health`)).status).toBe(200);
    expect(await (await fetch(`${base}/api/v1/session`)).json()).toEqual({ authRequired: true, authenticated: false });
    for (const p of ["/api/v1/bootstrap", "/api/v1/system", "/api/v1/mode", "/api/v1/layouts/helm", "/api/v1/apps/status"]) {
      expect((await fetch(base + p)).status).toBe(401);
    }
  });

  it("rejects a wrong password and issues an HttpOnly, SameSite=Strict session cookie for the right one", async () => {
    const { base } = await start();
    expect((await login(base, "nope")).res.status).toBe(401);
    const { res, cookie } = await login(base);
    expect(res.status).toBe(200);
    expect(res.headers.get("set-cookie")).toMatch(/HttpOnly; SameSite=Strict/);
    expect(res.headers.get("set-cookie")).not.toMatch(/Secure/); // plain-HTTP test request
    const boot = await fetch(`${base}/api/v1/bootstrap`, { headers: { Cookie: cookie } });
    expect(boot.status).toBe(200);
    const body = (await boot.json()) as any;
    expect(body.vessel.name).toBe("Test Vessel");
    expect(body.capabilities.control).toBe(false);
    // Secrets never reach the browser.
    expect(JSON.stringify(body)).not.toMatch(/scrypt|passwordHash|token/i);

    await fetch(`${base}/api/v1/session/logout`, { method: "POST", headers: { Cookie: cookie, Origin: base } });
    expect((await fetch(`${base}/api/v1/bootstrap`, { headers: { Cookie: cookie } })).status).toBe(401);
  });

  it("rate-limits password guessing", async () => {
    const { base } = await start();
    for (let i = 0; i < 10; i++) await login(base, "guess" + i);
    expect((await login(base)).res.status).toBe(429);
  });

  it("rejects state-changing requests from another origin (CSRF)", async () => {
    const { base } = await start();
    const { cookie } = await login(base);
    const put = (origin?: string) =>
      fetch(`${base}/api/v1/mode`, { method: "PUT", headers: { Cookie: cookie, "Content-Type": "application/json", ...(origin ? { Origin: origin } : {}) }, body: JSON.stringify({ mode: "at_anchor" }) });
    expect((await put("http://evil.example")).status).toBe(403);
    expect((await put()).status).toBe(403);
    expect((await put(base)).status).toBe(200);
  });

  it("persists the vessel mode with a timestamp and history", async () => {
    const { base, dataDir } = await start();
    const { cookie } = await login(base);
    const h = { Cookie: cookie, "Content-Type": "application/json", Origin: base };
    expect(((await (await fetch(`${base}/api/v1/mode`, { headers: h })).json()) as any).mode).toBe("harbour");
    expect((await fetch(`${base}/api/v1/mode`, { method: "PUT", headers: h, body: JSON.stringify({ mode: "autopilot" }) })).status).toBe(400);
    const r = (await (await fetch(`${base}/api/v1/mode`, { method: "PUT", headers: h, body: JSON.stringify({ mode: "underway" }) })).json()) as any;
    expect(r.mode).toBe("underway");
    expect(Date.parse(r.changedAt)).toBeGreaterThan(0);
    expect(r.history[0]).toMatchObject({ mode: "underway", from: "harbour" });
    const saved = JSON.parse(fs.readFileSync(path.join(dataDir, "vessel-mode.json"), "utf8"));
    expect(saved.mode).toBe("underway");
  });

  it("validates, saves and resets layouts", async () => {
    const { base } = await start();
    const { cookie } = await login(base);
    const h = { Cookie: cookie, "Content-Type": "application/json", Origin: base };
    const layout = (await (await fetch(`${base}/api/v1/layouts/helm`, { headers: h })).json()) as any;
    layout.helm.split = "60/40";
    layout.widgets.reverse();
    const saved = await fetch(`${base}/api/v1/layouts/helm`, { method: "PUT", headers: h, body: JSON.stringify(layout) });
    expect(saved.status).toBe(200);
    expect(((await (await fetch(`${base}/api/v1/layouts/helm`, { headers: h })).json()) as any).helm.split).toBe("60/40");
    expect((await fetch(`${base}/api/v1/layouts/overview`, { method: "PUT", headers: h, body: JSON.stringify(layout) })).status).toBe(400);
    expect((await fetch(`${base}/api/v1/layouts/helm`, { method: "PUT", headers: h, body: JSON.stringify({ ...layout, widgets: [{ id: "x", type: "rocket" }] }) })).status).toBe(400);
    expect((await fetch(`${base}/api/v1/layouts/helm`, { method: "PUT", headers: { ...h, "Content-Type": "text/plain" }, body: "{}" })).status).toBe(415);
    const reset = (await (await fetch(`${base}/api/v1/layouts/helm`, { method: "DELETE", headers: h })).json()) as any;
    expect(reset.helm.split).toBe("70/30");
  });

  it("sends a strict CSP that only allows configured iframe apps, and serves the SPA", async () => {
    const { base } = await start();
    const res = await fetch(`${base}/helm`);
    expect(res.status).toBe(200);
    expect(await res.text()).toMatch(/<title>James/);
    const csp = res.headers.get("content-security-policy")!;
    expect(csp).toMatch(/script-src 'self'/);
    expect(csp).toMatch(/frame-src http:\/\/127\.0\.0\.1:3000/);
    expect(csp).toMatch(/frame-ancestors 'self'/);
    expect(res.headers.get("x-frame-options")).toBe("SAMEORIGIN");
    expect((await fetch(`${base}/assets/app.js`)).headers.get("cache-control")).toMatch(/immutable/);
    expect(await (await fetch(`${base}/assets/../../../etc/passwd`)).text()).not.toMatch(/root:/);
    expect((await fetch(`${base}/assets/%2e%2e%2f%2e%2e%2fetc%2fpasswd`)).status).toBe(404);
  });

  it("allows auth mode none only on loopback (enforced by config) and then needs no login", async () => {
    const { base } = await start({ auth: { mode: "none" } }, {});
    expect((await fetch(`${base}/api/v1/bootstrap`)).status).toBe(200);
  });
});

const openStream = (url: string, headers: Record<string, string>) =>
  new Promise<{ ws: WebSocket; messages: StreamMessage[] }>((resolve, reject) => {
    const ws = new WebSocket(url, { headers });
    const messages: StreamMessage[] = [];
    ws.on("message", (d) => messages.push(JSON.parse(d.toString())));
    ws.on("open", () => resolve({ ws, messages }));
    ws.on("unexpected-response", (_q, r) => reject(new Error(String(r.statusCode))));
    ws.on("error", reject);
  });

describe("data streams", () => {
  it("rejects unauthenticated and cross-origin stream connections", async () => {
    const { base, port } = await start();
    const { cookie } = await login(base);
    await expect(openStream(`ws://127.0.0.1:${port}/api/v1/stream`, { Origin: base })).rejects.toThrow("401");
    await expect(openStream(`ws://127.0.0.1:${port}/api/v1/stream`, { Origin: "http://evil.example", Cookie: cookie })).rejects.toThrow("403");
  });

  it("streams live Signal K data end to end, separate from the demo feed", async () => {
    sk = await new MockSignalK().start();
    sk.full = { navigation: { speedOverGround: { value: 2.5, timestamp: new Date().toISOString(), $source: "nmea0183.GP" } } };
    const { base, port } = await start({ signalk: { enabled: true, url: sk.url } });
    const { cookie } = await login(base);
    await waitFor(() => james!.signalk!.status.state === "connected");
    const live = await openStream(`ws://127.0.0.1:${port}/api/v1/stream?feed=live`, { Origin: base, Cookie: cookie });
    const demo = await openStream(`ws://127.0.0.1:${port}/api/v1/stream?feed=demo&scenario=anchored`, { Origin: base, Cookie: cookie });
    const snap = await waitFor(() => live.messages.find((m) => m.type === "snapshot"));
    if (snap.type !== "snapshot") throw new Error();
    expect(snap.feed).toBe("live");
    expect(snap.points.map(fromWire).find((p) => p.id === "navigation.speedOverGround")?.value).toBe(2.5);
    expect(snap.sources.find((s) => s.id === "signalk")?.state).toBe("connected");
    expect(snap.sources.find((s) => s.id === "homeassistant")?.state).toBe("not_configured");

    await waitFor(() => sk!.sockets.size);
    sk.delta([{ path: "environment.depth.belowTransducer", value: 6.1 }]);
    const d = await waitFor(() => live.messages.find((m) => m.type === "delta" && m.points.some((p) => p.id === "environment.depth.belowTransducer")));
    expect(d).toBeTruthy();

    const demoSnap = await waitFor(() => demo.messages.find((m) => m.type === "snapshot"));
    if (demoSnap.type !== "snapshot") throw new Error();
    expect(demoSnap.feed).toBe("demo");
    expect(demoSnap.points.length).toBeGreaterThan(10);
    expect(demoSnap.points.map(fromWire).every((p) => p.source === "demo")).toBe(true);
    // Demo samples never enter the live hub, and nothing is published upstream.
    expect([...james!.live.points.values()].every((p) => p.source === "signalk")).toBe(true);
    expect((sk.received as Record<string, unknown>[]).every((m) => "subscribe" in m)).toBe(true);
    live.ws.close();
    demo.ws.close();
  });
});

describe("remote desktop proxy", () => {
  it("bridges an authenticated same-origin client to the configured upstream only", async () => {
    echo = net.createServer((s) => s.pipe(s));
    const echoPort = await listen(echo as unknown as import("node:http").Server);
    const { base, port } = await start({ vnc: { enabled: true, upstream: `tcp://127.0.0.1:${echoPort}`, maxClients: 1 } });
    const { cookie } = await login(base);
    await expect(openStream(`ws://127.0.0.1:${port}/api/v1/vnc`, { Origin: base })).rejects.toThrow("401");
    await expect(openStream(`ws://127.0.0.1:${port}/api/v1/vnc`, { Origin: "http://evil.example", Cookie: cookie })).rejects.toThrow("403");

    const ws = new WebSocket(`ws://127.0.0.1:${port}/api/v1/vnc?host=10.0.0.1&port=22`, ["binary"], { headers: { Origin: base, Cookie: cookie } });
    const got: Buffer[] = [];
    ws.on("message", (d: Buffer) => got.push(d));
    await new Promise((r) => ws.on("open", r));
    ws.send(Buffer.from("RFB 003.008\n"));
    await waitFor(() => Buffer.concat(got).toString() === "RFB 003.008\n");
    expect(ws.protocol).toBe("binary");

    // maxClients = 1
    await expect(openStream(`ws://127.0.0.1:${port}/api/v1/vnc`, { Origin: base, Cookie: cookie })).rejects.toThrow("429");
    ws.close();
    await waitFor(() => james!.vnc!.clients === 0);
  });
});
