/* eslint-disable @typescript-eslint/no-explicit-any */
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ConfigSchema } from "@james/marine/schema";
import type { NavCommand, NavigationState } from "@james/marine";
import { NavigationController } from "../src/opencpn/controller.js";
import { BridgeClient } from "../src/opencpn/bridge.js";
import type { OpenCpnRest } from "../src/opencpn/rest.js";
import { silentLogger } from "../src/adapters/common.js";
import { close, listen, waitFor } from "./helpers.js";
import { WR_GPX } from "./opencpn-fixtures.js";

const TOKEN = "a".repeat(64);

interface Route {
  guid: string;
  name: string;
  points: { guid: string; name: string; lat: number; lon: number }[];
}

/** Mock james_bridge_pi: an OpenCPN whose state the test controls. */
class MockBridge {
  server: http.Server;
  port = 0;
  instance = "inst-1";
  focus = true;
  focusAfterRequest = true;
  modal: string | null = null;
  routes: Route[] = [];
  active: string | null = null;
  activeWp: string | null = null;
  vp = { clat: 52, clon: 4, ppm: 0.02, rotation: 0, chartScale: 50000, width: 1000, height: 700, receivedAt: Date.now() };
  /** Apply a requested viewport change? (false = OpenCPN ignores it) */
  honourJump = true;
  events: { seq: number; at: number; id: string; body: string }[] = [];
  seq = 0;
  posts: { path: string; body: string }[] = [];
  wrWindowExists = false;
  files: Record<string, { name: string; data: Buffer }[]> = { wr_planned: [] };

  constructor() {
    this.server = http.createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => this.handle(req, res, body));
    });
  }
  async start() {
    this.port = await listen(this.server);
    return this;
  }
  stop() {
    return close(this.server);
  }
  push(id: string) {
    this.events.push({ seq: ++this.seq, at: Date.now(), id, body: "{}" });
  }
  private send(res: http.ServerResponse, status: number, obj: unknown) {
    res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(obj));
  }
  private routeJson(r: Route) {
    return {
      guid: r.guid,
      name: r.name,
      start: "",
      end: "",
      description: "",
      active: this.active === r.guid,
      visible: true,
      pointCount: r.points.length,
      points: r.points.map((p) => ({ ...p, active: this.activeWp === p.guid, time: null })),
    };
  }
  private handle(req: http.IncomingMessage, res: http.ServerResponse, body: string) {
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return this.send(res, 401, { error: "unauthorized" });
    const u = new URL(req.url!, "http://x");
    const q = new URLSearchParams(body);
    if (req.method === "POST") this.posts.push({ path: u.pathname, body });
    switch (`${req.method} ${u.pathname}`) {
      case "GET /v1/status":
        return this.send(res, 200, {
          bridge: { name: "james_bridge_pi", version: "0.1.0", api: "1.17" },
          instance: this.instance,
          startedAt: 0,
          now: Date.now(),
          opencpn: {
            mainWindowTitle: "OpenCPN 5.8.4",
            shuttingDown: false,
            canvasCount: 1,
            appActive: true,
            canvasHasFocus: this.focus,
            focusWindow: this.focus ? "OpenCPN 5.8.4" : "Route Manager",
            modalDialog: this.modal,
            windows: [{ name: "weather_routing", exists: this.wrWindowExists, shown: false, active: false }],
          },
        });
      case "GET /v1/navigation":
        return this.send(res, 200, {
          instance: this.instance,
          activeRouteGuid: this.active ?? "",
          activeWaypointGuid: this.activeWp ?? "",
          routeCount: this.routes.length,
          fix: { lat: 52.1, lon: 4.1, cog: 270, sog: 6, var: null, hdt: null, fixTime: 0, nSats: 8, receivedAt: Date.now() },
          leg: this.active ? { xte: -0.1, btw: 280, dtw: 1.5, waypointName: "002", arrival: false, receivedAt: Date.now() } : null,
          viewport: this.vp,
          eventSeq: this.seq,
        });
      case "GET /v1/routes":
        return this.send(res, 200, { instance: this.instance, activeRouteGuid: this.active ?? "", activeWaypointGuid: this.activeWp ?? "", routes: this.routes.map((r) => this.routeJson(r)) });
      case "GET /v1/events": {
        const after = Number(u.searchParams.get("after"));
        const reply = () => this.send(res, 200, { instance: this.instance, latest: this.seq, oldest: 0, events: this.events.filter((e) => e.seq > after) });
        if (this.seq > after) return reply();
        return void setTimeout(reply, 150);
      }
      case "GET /v1/files":
        return this.send(res, 200, { kind: u.searchParams.get("kind"), dirs: [], files: (this.files[u.searchParams.get("kind")!] ?? []).map((f) => ({ dir: 0, name: f.name, size: f.data.length, mtime: 1 })) });
      case "GET /v1/file": {
        const f = (this.files[u.searchParams.get("kind")!] ?? []).find((x) => x.name === u.searchParams.get("name"));
        if (!f) return this.send(res, 404, { error: "not_found" });
        return res.writeHead(200, { "Content-Type": "application/octet-stream" }).end(f.data);
      }
      case "POST /v1/canvas/focus":
        if (this.modal) return this.send(res, 409, { error: "modal_dialog_open", message: `A blocking OpenCPN dialog is open: ${this.modal}` });
        if (this.focusAfterRequest) this.focus = true;
        return this.send(res, 200, { requested: true });
      case "POST /v1/canvas/zoom": {
        const ppm = this.vp.ppm * Number(q.get("factor"));
        if (this.honourJump) this.vp = { ...this.vp, ppm };
        return this.send(res, 200, { requested: true, ppm });
      }
      case "POST /v1/canvas/jump":
        if (this.honourJump) this.vp = { ...this.vp, clat: Number(q.get("lat")), clon: Number(q.get("lon")), ppm: Number(q.get("ppm")) };
        return this.send(res, 200, { requested: true });
      case "POST /v1/windows/show":
        if (!this.wrWindowExists) return this.send(res, 404, { error: "not_open", message: "not open" });
        return this.send(res, 200, { shown: true });
      case "POST /v1/routes/import": {
        const guid = q.get("guid") || `imp-${this.routes.length}`;
        const pts = q.getAll("pt").map((p, i) => {
          const [lat, lon, name] = p.split("|");
          return { guid: `${guid}-${i}`, name: name!, lat: Number(lat), lon: Number(lon) };
        });
        const r = { guid, name: q.get("name")!, points: pts };
        this.routes.push(r);
        return this.send(res, 200, { imported: true, route: this.routeJson(r) });
      }
      default:
        return this.send(res, 404, { error: "not_found" });
    }
  }
}

const route = (guid: string, n = 3): Route => ({
  guid,
  name: `Route ${guid}`,
  points: Array.from({ length: n }, (_, i) => ({ guid: `${guid}-p${i}`, name: `00${i + 1}`, lat: 52 + i * 0.01, lon: 4 + i * 0.01 })),
});

let mock: MockBridge | null = null;
let ctl: NavigationController | null = null;
afterEach(async () => {
  await ctl?.stop();
  ctl = null;
  await mock?.stop();
  mock = null;
});

async function setup(opts: { navigationCommands?: "enabled" | "disabled"; rest?: Partial<OpenCpnRest> | null } = {}) {
  mock = await new MockBridge().start();
  const config = ConfigSchema.parse({
    experiments: { navigation: true },
    opencpn: { bridge: { enabled: true, url: `http://127.0.0.1:${mock.port}` }, navigationCommands: opts.navigationCommands ?? "disabled" },
  });
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "james-nav-"));
  ctl = new NavigationController({
    config,
    secrets: { opencpnBridgeToken: TOKEN },
    dataDir,
    log: silentLogger,
    bridge: new BridgeClient({ url: `http://127.0.0.1:${mock.port}`, token: TOKEN }),
    rest: (opts.rest as OpenCpnRest) ?? null,
    intervals: { navFast: 40, navSlow: 40, status: 40, routes: 80, eventsWait: 0 },
  });
  const states: NavigationState[] = [];
  ctl.subscribe((s) => states.push(s));
  ctl.start();
  await waitFor(() => ctl!.state().bridge.state === "connected" && ctl!.state().routes !== null);
  return { mock, ctl, states };
}

let n = 0;
const cmd = (op: NavCommand["op"], args: Record<string, unknown> = {}, extra: Partial<NavCommand> = {}): NavCommand => ({ op, requestId: `r${n++}`, clientId: "tab-A", clientLabel: "iPad A", args, ...extra });

describe("NavigationController — state", () => {
  it("mirrors OpenCPN through the bridge and never reports an active route OpenCPN does not report", async () => {
    const { mock, ctl } = await setup();
    mock.routes = [route("r1")];
    await waitFor(() => ctl.state().routes?.length === 1);
    const s = ctl.state();
    expect(s.opencpn.version).toBe("5.8.4");
    expect(s.active).toBeNull(); // "" from the bridge means none
    expect(s.leg).toBeNull();
    expect(s.routes![0]!.distanceNm).toBeGreaterThan(0);
    mock.active = "r1";
    mock.activeWp = "r1-p1";
    mock.push("OCPN_RTE_ACTIVATED");
    await waitFor(() => ctl.state().active?.routeGuid === "r1");
    expect(ctl.state().active!.waypointName).toBe("002");
    expect(ctl.state().leg!.btwDeg).toBe(280);
  });

  it("reports an unreachable bridge instead of keeping old data", async () => {
    const { mock, ctl } = await setup();
    await mock.stop();
    await waitFor(() => ctl.state().bridge.state === "unreachable", 8000);
    expect(ctl.state().routes).toBeNull();
    expect(ctl.state().fix).toBeNull();
    expect(ctl.state().opencpn.available).toBe(false);
    mock.server = http.createServer(); // allow afterEach close
    await listen(mock.server);
  });

  it("detects an OpenCPN restart and voids route drawing", async () => {
    const { mock, ctl } = await setup();
    expect((await ctl.command(cmd("routeCreation.begin"))).outcome).toBe("ready");
    mock.instance = "inst-2";
    await waitFor(() => ctl.state().opencpn.restartedAt !== null);
    expect(ctl.state().routeCreation.phase).toBe("idle");
    expect(ctl.state().routeCreation.lastResult?.outcome).toBe("unknown");
  });
});

describe("NavigationController — route drawing", () => {
  it("runs begin → keys → finish with read-back, one holder at a time", async () => {
    const { mock, ctl } = await setup();
    mock.routes = [route("old", 2)];
    await waitFor(() => ctl.state().routes?.length === 1);
    const b = await ctl.command(cmd("routeCreation.begin"));
    expect(b).toMatchObject({ outcome: "ready", key: "route.start" });
    // A second device is refused while the first draws.
    expect((await ctl.command(cmd("routeCreation.begin", {}, { clientId: "tab-B" }))).outcome).toBe("failed");
    expect((await ctl.command(cmd("input.prepare", { key: "route.finish" }, { clientId: "tab-B" }))).outcome).toBe("failed");
    expect((await ctl.command(cmd("input.sent", { key: "route.start" }))).outcome).toBe("requested");
    // The user taps three points in OpenCPN.
    mock.routes.push(route("new", 3));
    await waitFor(() => ctl.state().routeCreation.pointCount === 3 && ctl.state().routeCreation.phase === "drawing");
    expect(ctl.state().routeCreation.routeGuid).toBe("new");
    // Undo: OpenCPN removes the last point.
    expect((await ctl.command(cmd("input.prepare", { key: "route.undoPoint" }))).outcome).toBe("ready");
    mock.routes[1]!.points.pop();
    expect((await ctl.command(cmd("input.sent", { key: "route.undoPoint" }))).outcome).toBe("confirmed");
    expect((await ctl.command(cmd("input.prepare", { key: "route.finish" }))).outcome).toBe("ready");
    const f = await ctl.command(cmd("input.sent", { key: "route.finish" }));
    expect(f).toMatchObject({ outcome: "confirmed", data: { guid: "new" } });
    expect(ctl.state().routeCreation).toMatchObject({ phase: "idle", holderId: null, lastResult: { outcome: "saved" } });
  });

  it("refuses keys when the chart cannot get keyboard focus or a dialog is open", async () => {
    const { mock, ctl } = await setup();
    mock.focus = false;
    mock.focusAfterRequest = false;
    expect((await ctl.command(cmd("routeCreation.begin"))).outcome).toBe("failed");
    mock.focusAfterRequest = true;
    mock.modal = "Route Properties";
    const r = await ctl.command(cmd("routeCreation.begin"));
    expect(r.outcome).toBe("failed");
    expect(r.message).toMatch(/Route Properties/);
    expect(ctl.state().routeCreation.phase).toBe("idle");
  });

  it("only allows allowlisted keys, never Ctrl+R outside begin", async () => {
    const { ctl } = await setup();
    await ctl.command(cmd("routeCreation.begin"));
    for (const key of ["route.start", "chart.toggleFollow", "mob", ""]) {
      expect((await ctl.command(cmd("input.prepare", { key }))).outcome).toBe("failed");
    }
  });

  it("returns the first result for a repeated request id", async () => {
    const { mock, ctl } = await setup();
    const c = cmd("routeCreation.begin");
    const [a, b] = await Promise.all([ctl.command(c), ctl.command({ ...c })]);
    expect(a).toBe(b);
    expect(mock.posts.filter((p) => p.path === "/v1/canvas/focus").length).toBeLessThanOrEqual(1);
  });
});

describe("NavigationController — start/stop navigation (safety)", () => {
  it("requires confirmation and falls back to OpenCPN when activation is disabled", async () => {
    const { mock, ctl } = await setup();
    mock.routes = [route("r1")];
    await waitFor(() => ctl.state().routes?.length === 1);
    expect((await ctl.command(cmd("nav.activate", { guid: "r1" }))).outcome).toBe("failed");
    const r = await ctl.command(cmd("nav.activate", { guid: "r1" }, { confirm: true }));
    expect(r.outcome).toBe("fallback");
    expect(r.instructions?.length).toBeGreaterThan(0);
    expect(ctl.state().active).toBeNull();
    expect(mock.posts).toHaveLength(0); // nothing was sent to OpenCPN
  });

  it("confirms REST activation only after OpenCPN reports the route active", async () => {
    let calls = 0;
    const rest: Partial<OpenCpnRest> = {
      paired: { source: "james", apikey: "x", fingerprint256: "y", pairedAt: 0 },
      activateRoute: async () => {
        calls++;
        return 0;
      },
      version: async () => "5.10.2",
    };
    const { mock, ctl } = await setup({ navigationCommands: "enabled", rest });
    mock.routes = [route("r1")];
    await waitFor(() => ctl.state().routes?.length === 1);
    // OpenCPN says OK but never activates → unknown, not confirmed.
    const u = await ctl.command(cmd("nav.activate", { guid: "r1" }, { confirm: true }));
    expect(u.outcome).toBe("unknown");
    expect(calls).toBe(1);
    // OpenCPN activates → confirmed.
    (rest as any).activateRoute = async () => {
      mock.active = "r1";
      return 0;
    };
    expect((await ctl.command(cmd("nav.activate", { guid: "r1" }, { confirm: true }))).outcome).toBe("confirmed");
  });

  it("reads back after a lost REST reply instead of guessing", async () => {
    const rest: Partial<OpenCpnRest> = {
      paired: { source: "james", apikey: "x", fingerprint256: "y", pairedAt: 0 },
      activateRoute: async () => {
        throw Object.assign(new Error("socket hang up"), { kind: "unreachable" });
      },
      version: async () => "5.12.4",
    };
    const { mock, ctl } = await setup({ navigationCommands: "enabled", rest });
    mock.routes = [route("r1")];
    await waitFor(() => ctl.state().routes?.length === 1);
    expect((await ctl.command(cmd("nav.activate", { guid: "r1" }, { confirm: true }))).outcome).toBe("unknown");
  });

  it("never claims to stop navigation; waits for OpenCPN and keeps the route", async () => {
    const { mock, ctl } = await setup();
    mock.routes = [route("r1")];
    mock.active = "r1";
    await waitFor(() => ctl.state().active !== null);
    expect((await ctl.command(cmd("nav.deactivate"))).outcome).toBe("failed"); // no confirmation
    const r = await ctl.command(cmd("nav.deactivate", {}, { confirm: true }));
    expect(r.outcome).toBe("fallback");
    expect(ctl.state().active?.routeGuid).toBe("r1");
    expect(ctl.state().pending?.op).toBe("nav.deactivate");
    mock.active = null;
    await waitFor(() => ctl.state().active === null && ctl.state().pending === null);
    expect(ctl.state().routes?.[0]?.guid).toBe("r1");
  });
});

describe("NavigationController — chart and weather", () => {
  it("confirms view changes only from the viewport read-back", async () => {
    const { mock, ctl } = await setup();
    expect((await ctl.command(cmd("chart.zoom", { factor: 2 }))).outcome).toBe("confirmed");
    mock.honourJump = false;
    expect((await ctl.command(cmd("chart.zoom", { factor: 2 }))).outcome).toBe("requested");
    expect((await ctl.command(cmd("chart.zoom", { factor: 9 }))).outcome).toBe("failed");
  });

  it("guides to OpenCPN when the plugin window was never opened", async () => {
    const { ctl } = await setup();
    const r = await ctl.command(cmd("window.show", { name: "weather_routing" }));
    expect(r.outcome).toBe("fallback");
    expect((await ctl.command(cmd("window.show", { name: "anything" }))).outcome).toBe("failed");
  });

  it("saves an exported weather route without activating it, once", async () => {
    const { mock, ctl } = await setup();
    mock.files.wr_planned = [{ name: "WXRoute_a.gpx", data: Buffer.from(WR_GPX) }];
    const o = await ctl.weatherOverview();
    expect(o.planned).toHaveLength(1);
    expect(o.grib.files).toEqual([]);
    const r = await ctl.command(cmd("weather.saveRoute", { file: "WXRoute_a.gpx" }));
    expect(r.outcome).toBe("confirmed");
    expect(mock.routes).toHaveLength(1);
    expect(mock.active).toBeNull();
    expect(mock.routes[0]!.points).toHaveLength(4);
    await waitFor(() => ctl.state().routes?.length === 1);
    const again = await ctl.command(cmd("weather.saveRoute", { file: "WXRoute_a.gpx" }));
    expect(again.message).toMatch(/already/);
    expect(mock.routes).toHaveLength(1);
    expect((await ctl.command(cmd("weather.saveRoute", { file: "../etc/passwd" }))).outcome).toBe("failed");
  });

  it("flags missing GRIB data in the plan check", async () => {
    const { ctl } = await setup();
    const r = await ctl.weatherPlanCheck({ from: { lat: 52.46, lon: 4.55, label: "A" }, to: { lat: 52.47, lon: 1.76, label: "B" }, departure: Date.now() + 3600_000, expectedSpeedKn: 5, preset: "balanced" });
    expect(r.checks.find((c) => c.id === "grib")?.state).toBe("fail");
    expect(r.checks.find((c) => c.id === "boat")?.state).toBe("fail");
  });
});
