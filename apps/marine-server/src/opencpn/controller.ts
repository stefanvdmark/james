/**
 * NavigationController: keeps James in step with OpenCPN through the
 * james_bridge_pi plugin and executes the experimental Navigation view's
 * commands. OpenCPN stays authoritative: every state James shows is read back
 * from OpenCPN, and every command result says whether it was confirmed by a
 * read-back, merely requested, or has to be done in OpenCPN's own UI.
 *
 * Mechanisms, best first: the bridge's OpenCPN 5.14 plugin API (route drawing,
 * activation, follow mode), OpenCPN's REST server (activation, 5.10+), verified
 * keyboard shortcuts through the user's own noVNC connection (route drawing on
 * older OpenCPN, undo), and guided steps in OpenCPN's own UI.
 *
 * Safety rules enforced here:
 *  - route activation only on an explicit, confirmed request; never after a
 *    reconnect, never automatically from weather routing; from James only when
 *    both opencpn.navigationCommands and the bridge's own opt-in allow it, and
 *    never silently replacing another active route;
 *  - "active" is only reported when OpenCPN reports the route active;
 *  - no deactivation on browser disconnect;
 *  - keyboard input only for allowlisted shortcuts, only after the bridge has
 *    verified that OpenCPN's chart canvas has keyboard focus and no modal
 *    dialog is open, and only to the client holding the route-creation lock;
 *  - nothing here can reach an autopilot: OpenCPN's own NMEA outputs are the
 *    only path, and route activation is disabled unless configured.
 */
import {
  bboxOf,
  fitPpm,
  isWeatherRoutingName,
  NAV_KEYS,
  routeLengthNm,
  type NavCapability,
  type NavCommand,
  type NavCommandResult,
  type NavEvent,
  type NavigationState,
  type NavKeyAction,
  type NavRoute,
  type NavWindowState,
  type RouteCreationState,
  type WeatherOverview,
  type WeatherPlanInput,
} from "@james/marine";
import type { Config, Secrets } from "@james/marine/schema";
import type { Logger } from "../adapters/common.js";
import { BridgeClient, BridgeError, type BridgeNavigation, type BridgeRoute, type BridgeStatus } from "./bridge.js";
import { OpenCpnRest, REST_RESULT, RestError } from "./rest.js";
import { planChecks, WeatherInventory } from "./weather.js";

const LOCK_IDLE_MS = 15 * 60_000;
const AWAIT_NATIVE_MS = 3 * 60_000;
const MAX_EVENTS = 30;

export interface ControllerOptions {
  config: Config;
  secrets: Secrets;
  dataDir: string;
  log: Logger;
  clock?: () => number;
  /** Test hook: replace the bridge client. */
  bridge?: BridgeClient | null;
  rest?: OpenCpnRest | null;
  /** Poll intervals (ms); tests shorten them. */
  intervals?: Partial<{ navFast: number; navSlow: number; status: number; routes: number; eventsWait: number }>;
}

type Listener = (s: NavigationState) => void;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const nz = (s: string | null | undefined) => (s ? s : null);

export function versionFromTitle(title: string | null | undefined): string | null {
  const m = title?.match(/OpenCPN\s+(\d+\.\d+(?:\.\d+)?)/);
  return m ? m[1]! : null;
}

function cmpVersion(a: string, b: string): number {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

export class NavigationController {
  readonly bridge: BridgeClient | null;
  readonly rest: OpenCpnRest | null;
  private readonly clock: () => number;
  private readonly log: Logger;
  private readonly iv: { navFast: number; navSlow: number; status: number; routes: number; eventsWait: number };
  private readonly weather: WeatherInventory;

  private listeners = new Set<Listener>();
  private stopped = false;
  private timers = new Set<NodeJS.Timeout>();
  private emitTimer: NodeJS.Timeout | null = null;
  private lastEmitted = "";

  // --- mirrored OpenCPN state ---
  private bridgeState: NavigationState["bridge"];
  private restState: NavigationState["rest"];
  private status: BridgeStatus | null = null;
  private nav: BridgeNavigation | null = null;
  private routes: NavRoute[] | null = null;
  private routesAt: number | null = null;
  private routesDirty = true;
  private instance: string | null = null;
  private restartedAt: number | null = null;
  private eventSeq = 0;
  private events: NavEvent[] = [];
  private creation: RouteCreationState = { phase: "idle", holder: null, holderId: null, startedAt: null, routeGuid: null, pointCount: 0, lastResult: null };
  private creationBaseline = new Set<string>();
  private creationTouched = 0;
  private pending: NavigationState["pending"] = null;
  private awaiting: null | { kind: "activate" | "deactivate"; guid: string; until: number } = null;
  private busy = new Set<string>();
  private recent = new Map<string, Promise<NavCommandResult>>();
  private restPinFingerprint: string | null = null;
  private lastRestProbe = 0;

  constructor(private readonly o: ControllerOptions) {
    this.clock = o.clock ?? Date.now;
    this.log = o.log;
    this.iv = { navFast: 1000, navSlow: 5000, status: 3000, routes: 15_000, eventsWait: 20, ...o.intervals };
    this.weather = new WeatherInventory(this.clock);
    const b = o.config.opencpn.bridge;
    const token = o.secrets.opencpnBridgeToken;
    this.bridge = o.bridge !== undefined ? o.bridge : b.enabled && token ? new BridgeClient({ url: b.url, token }) : null;
    this.bridgeState = {
      state: !b.enabled ? "disabled" : this.bridge ? "connecting" : "not_configured",
      detail: !b.enabled ? "The OpenCPN bridge is disabled in the configuration." : this.bridge ? null : "No bridge token in secrets.json (run: james-interface set-opencpn-token).",
      version: null,
      instance: null,
      lastOkAt: null,
      features: null,
    };
    const r = o.config.opencpn.rest;
    this.rest = o.rest !== undefined ? o.rest : r.enabled ? new OpenCpnRest(r.url, r.source, o.dataDir) : null;
    this.restState = {
      state: !r.enabled ? "disabled" : this.rest?.paired ? "paired" : "unpaired",
      detail: !r.enabled ? "OpenCPN REST (5.10+) is disabled in the configuration." : null,
      version: null,
    };
  }

  // --- lifecycle -------------------------------------------------------------

  start() {
    if (!this.bridge) return;
    void this.loop("status", () => this.pollStatus(), () => this.iv.status * (this.listeners.size ? 1 : 5));
    void this.loop("nav", () => this.pollNav(), () => (this.listeners.size ? this.iv.navFast : this.iv.navSlow));
    void this.loop("routes", () => this.pollRoutes(), () => (this.creation.phase !== "idle" ? 1000 : this.routesDirty ? 500 : this.iv.routes));
    void this.eventsLoop();
    if (this.rest) void this.probeRest();
  }

  async stop() {
    this.stopped = true;
    for (const t of this.timers) clearTimeout(t);
    if (this.emitTimer) clearTimeout(this.emitTimer);
    this.bridge?.close();
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    fn(this.state());
    return () => this.listeners.delete(fn);
  }

  private wait(ms: number) {
    return new Promise<void>((resolve) => {
      const t = setTimeout(() => {
        this.timers.delete(t);
        resolve();
      }, ms);
      this.timers.add(t);
    });
  }

  private async loop(name: string, step: () => Promise<void>, interval: () => number) {
    let failures = 0;
    while (!this.stopped) {
      try {
        await step();
        failures = 0;
      } catch (err) {
        failures++;
        this.linkError(err, name);
      }
      if (this.stopped) return;
      const base = interval();
      await this.wait(failures ? Math.min(10_000, base * 2 ** Math.min(failures, 3)) : base);
    }
  }

  private linkError(err: unknown, where: string) {
    const e = err as BridgeError;
    const state = e instanceof BridgeError ? (e.kind === "auth" ? "auth_failed" : e.kind === "unreachable" || e.kind === "timeout" ? "unreachable" : "error") : "error";
    if (this.bridgeState.state !== state || this.bridgeState.detail !== e.message) {
      this.log.warn({ area: "opencpn", where, error: e.message }, "OpenCPN bridge request failed");
      this.bridgeState = { ...this.bridgeState, state, detail: e.message };
      this.changed();
    }
  }

  private linkOk(instance: string | null) {
    const now = this.clock();
    if (instance && this.instance && instance !== this.instance) {
      // OpenCPN (or the plugin) restarted: whatever James knew is void.
      this.log.info({ area: "opencpn", previous: this.instance, instance }, "OpenCPN restarted");
      this.restartedAt = now;
      this.eventSeq = 0;
      this.routesDirty = true;
      if (this.creation.phase !== "idle") this.endCreation("unknown", "OpenCPN restarted while a route was being drawn.");
      this.pushEvent({ seq: 0, at: now, id: "JAMES_OPENCPN_RESTARTED", text: "OpenCPN restarted" });
    }
    if (instance) this.instance = instance;
    if (this.bridgeState.state !== "connected") {
      this.bridgeState = { ...this.bridgeState, state: "connected", detail: null };
      this.routesDirty = true;
    }
    this.bridgeState.lastOkAt = now;
    this.bridgeState.instance = this.instance;
  }

  // --- polling ---------------------------------------------------------------

  private async pollStatus() {
    const s = await this.bridge!.status();
    this.linkOk(s.instance);
    this.bridgeState.version = s.bridge.version;
    this.bridgeState.features = s.features ?? null;
    const prevFocus = this.status?.opencpn.canvasHasFocus;
    this.status = s;
    if (this.creation.phase === "drawing" && prevFocus && !s.opencpn.canvasHasFocus) {
      // OpenCPN finishes route creation when its canvas loses focus (ChartCanvas::OnKillFocus).
      this.addNote("OpenCPN's chart lost keyboard focus; OpenCPN finishes the route in that case.");
    }
    this.expireLock();
    if (this.rest && this.clock() - this.lastRestProbe > 60_000) void this.probeRest();
    this.changed();
  }

  private async pollNav() {
    const n = await this.bridge!.navigation();
    this.linkOk(n.instance ?? null);
    const prev = this.nav;
    this.nav = n;
    if (!prev || prev.routeCount !== n.routeCount || prev.activeRouteGuid !== n.activeRouteGuid || prev.activeWaypointGuid !== n.activeWaypointGuid) this.routesDirty = true;
    const active = nz(n.activeRouteGuid);
    if (this.awaiting) {
      const done = this.awaiting.kind === "activate" ? active === this.awaiting.guid : active !== this.awaiting.guid;
      if (done || this.clock() > this.awaiting.until) this.awaiting = null;
    }
    this.changed();
  }

  private async pollRoutes() {
    if (!this.routesDirty && this.creation.phase === "idle" && this.routesAt && this.clock() - this.routesAt < this.iv.routes - 50) return;
    const r = await this.bridge!.routes(true);
    this.linkOk(r.instance ?? null);
    this.routes = r.routes.map(toNavRoute);
    this.routesAt = this.clock();
    this.routesDirty = false;
    if (this.creation.phase === "drawing" || this.creation.phase === "starting") {
      const fresh = r.routes.filter((x) => !this.creationBaseline.has(x.guid));
      const mine = fresh.find((x) => x.guid === this.creation.routeGuid) ?? fresh.at(-1);
      if (mine) {
        if (this.creation.phase === "starting") this.creation.phase = "drawing";
        if (mine.pointCount !== this.creation.pointCount || this.creation.routeGuid !== mine.guid) this.creationTouched = this.clock();
        this.creation = { ...this.creation, routeGuid: mine.guid, pointCount: mine.pointCount };
      } else if (this.creation.routeGuid) {
        // The route vanished while drawing: OpenCPN deleted it (finished with fewer than two points).
        this.endCreation("discarded", "OpenCPN no longer lists the route (it keeps routes only with two or more points).");
      }
    }
    this.changed();
  }

  private async eventsLoop() {
    while (!this.stopped) {
      try {
        const r = await this.bridge!.events(this.eventSeq, this.iv.eventsWait);
        this.linkOk(r.instance ?? null);
        let routeEvent = false;
        for (const e of r.events) {
          if (e.seq <= this.eventSeq) continue;
          this.eventSeq = e.seq;
          const last = this.events.at(-1);
          if (last && last.id === e.id && last.text === e.body && e.at - last.at < 2000) continue; // OpenCPN posts several messages twice
          this.pushEvent({ seq: e.seq, at: e.at, id: e.id, text: e.body });
          if (e.id.startsWith("OCPN_RTE_") || e.id.startsWith("OCPN_WPT_")) routeEvent = true;
        }
        if (r.latest < this.eventSeq) this.eventSeq = 0; // bridge restarted its sequence
        if (routeEvent) {
          this.routesDirty = true;
          void this.pollNav().catch(() => undefined);
        }
        if (r.events.length) this.changed();
      } catch (err) {
        this.linkError(err, "events");
        await this.wait(3000);
      }
    }
  }

  private async probeRest() {
    if (!this.rest) return;
    this.lastRestProbe = this.clock();
    try {
      const v = await this.rest.version();
      this.restState = {
        state: this.rest.paired ? "paired" : this.restState.state === "pairing" ? "pairing" : "unpaired",
        version: v,
        detail: v && cmpVersion(v, "5.10.0") < 0 ? `OpenCPN ${v} has no route activation in its REST server.` : null,
      };
    } catch (err) {
      const e = err as RestError;
      this.restState = { ...this.restState, state: e.kind === "tls" ? "error" : "unreachable", detail: e.message };
    }
    this.changed();
  }

  // --- state -----------------------------------------------------------------

  private pushEvent(e: NavEvent) {
    this.events.push(e);
    if (this.events.length > MAX_EVENTS) this.events.splice(0, this.events.length - MAX_EVENTS);
  }
  private addNote(text: string) {
    this.pushEvent({ seq: 0, at: this.clock(), id: "JAMES_NOTE", text });
  }

  private changed() {
    if (this.emitTimer || !this.listeners.size) return;
    this.emitTimer = setTimeout(() => {
      this.emitTimer = null;
      const s = this.state();
      const key = JSON.stringify({ ...s, serverTime: 0 });
      if (key === this.lastEmitted) return;
      this.lastEmitted = key;
      for (const l of this.listeners) l(s);
    }, 150);
  }

  windowState(name: string): NavWindowState | null {
    const w = this.status?.opencpn.windows.find((x) => x.name === name);
    return w ? { exists: w.exists, shown: w.shown, active: w.active } : null;
  }

  state(): NavigationState {
    const now = this.clock();
    const connected = this.bridgeState.state === "connected";
    const n = connected ? this.nav : null;
    const activeGuid = nz(n?.activeRouteGuid);
    const activeRoute = activeGuid ? this.routes?.find((r) => r.guid === activeGuid) : undefined;
    const wpGuid = nz(n?.activeWaypointGuid);
    const windows: Record<string, NavWindowState> = {};
    for (const w of this.status?.opencpn.windows ?? []) windows[w.name] = { exists: w.exists, shown: w.shown, active: w.active };
    return {
      enabled: true,
      serverTime: now,
      navigationCommands: this.o.config.opencpn.navigationCommands,
      bridge: { ...this.bridgeState },
      rest: { ...this.restState },
      opencpn: {
        available: this.bridgeState.state === "connected" ? true : this.bridgeState.state === "unreachable" ? false : null,
        version: versionFromTitle(this.status?.opencpn.mainWindowTitle) ?? this.restState.version,
        canvasHasFocus: connected ? (this.status?.opencpn.canvasHasFocus ?? null) : null,
        appActive: connected ? (this.status?.opencpn.appActive ?? null) : null,
        modalDialog: connected ? (this.status?.opencpn.modalDialog ?? null) : null,
        windows,
        restartedAt: this.restartedAt,
      },
      routes: connected ? this.routes : null,
      routesAt: this.routesAt,
      active: activeGuid
        ? {
            routeGuid: activeGuid,
            routeName: activeRoute?.name ?? "",
            waypointGuid: wpGuid,
            waypointName: activeRoute?.points.find((p) => p.guid === wpGuid)?.name ?? null,
            confirmedAt: this.bridgeState.lastOkAt ?? now,
          }
        : null,
      leg: activeGuid && n?.leg ? { xteNm: n.leg.xte, btwDeg: n.leg.btw, dtwNm: n.leg.dtw, waypointName: n.leg.waypointName, arrival: n.leg.arrival, receivedAt: n.leg.receivedAt } : null,
      fix: n?.fix ? { lat: n.fix.lat, lon: n.fix.lon, sogKn: n.fix.sog, cogDeg: n.fix.cog, receivedAt: n.fix.receivedAt, fixTime: n.fix.fixTime || null } : null,
      follow: connected ? (n?.follow ?? this.status?.follow ?? null) : null,
      viewport: n?.viewport ? { clat: n.viewport.clat, clon: n.viewport.clon, ppm: n.viewport.ppm, width: n.viewport.width, height: n.viewport.height, rotation: n.viewport.rotation } : null,
      routeCreation: { ...this.creation },
      events: [...this.events],
      pending: this.pending ?? (this.awaiting ? { op: this.awaiting.kind === "activate" ? "nav.activate" : "nav.deactivate", startedAt: this.awaiting.until - AWAIT_NATIVE_MS, holder: null } : null),
      capabilities: this.capabilities(),
    };
  }

  private bridgeNavigation(): { ok: boolean; why: string } {
    if (this.o.config.opencpn.navigationCommands !== "enabled") return { ok: false, why: "Route activation from James is disabled in the configuration (opencpn.navigationCommands)." };
    const f = this.bridgeState.features;
    if (!f?.navigation) return { ok: false, why: "The OpenCPN bridge cannot activate routes (needs OpenCPN 5.14 and bridge 0.2)." };
    if (!f.navigationCommandsEnabled) return { ok: false, why: "Route activation is not enabled in the OpenCPN bridge (its navigation-commands file)." };
    return { ok: true, why: "" };
  }

  /** Which mechanism James would use to activate a route right now. */
  private activation(): { via: "bridge" | "rest" | null; why: string } {
    const b = this.bridgeNavigation();
    if (b.ok) return { via: "bridge", why: "" };
    const r = this.restActivation();
    if (r.ok) return { via: "rest", why: "" };
    // Explain the most relevant blocker: the bridge on OpenCPN 5.14+, otherwise REST.
    return { via: null, why: this.bridgeState.features?.navigation || this.o.config.opencpn.navigationCommands !== "enabled" ? b.why : r.why };
  }

  private restActivation(): { ok: boolean; why: string } {
    if (this.o.config.opencpn.navigationCommands !== "enabled") return { ok: false, why: "Route activation from James is disabled in the configuration (opencpn.navigationCommands)." };
    if (!this.rest) return { ok: false, why: "OpenCPN's REST server (5.10+) is not enabled in the James configuration." };
    if (this.restState.version && cmpVersion(this.restState.version, "5.10.0") < 0) return { ok: false, why: `OpenCPN ${this.restState.version} cannot activate routes through REST.` };
    if (!this.rest.paired) return { ok: false, why: "James is not paired with OpenCPN's REST server." };
    return { ok: true, why: "" };
  }

  capabilities(): NavCapability[] {
    const br = this.bridgeState.state === "connected";
    const brWhy = br ? "" : `Needs the OpenCPN bridge (${this.bridgeState.state.replace("_", " ")}).`;
    const c = (id: NavCapability["id"], label: string, mechanism: NavCapability["mechanism"], status: NavCapability["status"], detail: string): NavCapability => ({ id, label, mechanism, status, detail });
    const f = br ? this.bridgeState.features : null;
    const act = this.activation();
    const deact = this.bridgeNavigation();
    return [
      c("chart.view", "Chart view", "native-ui", "available", "OpenCPN's chart through the shared noVNC connection."),
      c("chart.zoom", "Zoom", br ? "bridge" : "native-ui", br ? "available" : "fallback", br ? "CanvasJumpToPosition through the bridge; read back from the viewport." : "Pinch or use OpenCPN's zoom buttons in the chart."),
      c("chart.center", "Center on vessel", br ? "bridge" : "native-ui", br ? "available" : "fallback", br ? "Jumps to OpenCPN's own position fix." : brWhy),
      f?.follow
        ? c("chart.follow", "Follow vessel", "bridge", "available", "OpenCPN's follow mode through the plugin API; read back.")
        : c("chart.follow", "Follow vessel", "native-ui", "fallback", "This OpenCPN/bridge does not expose follow mode; use OpenCPN's follow button."),
      c("routes.list", "Routes", "bridge", br ? "available" : "unavailable", br ? "Read from OpenCPN's route list." : brWhy),
      f?.routeCreation
        ? c("routes.create", "Create route", "bridge", "available", "OpenCPN's own route tool started through the plugin API (5.14+); tap points in the chart.")
        : c("routes.create", "Create route", "keyboard", br ? "available" : "unavailable", br ? "Ctrl+R after the bridge verifies chart focus; tap points in the chart." : brWhy),
      c("routes.undoPoint", "Undo last point", "keyboard", br ? "available" : "unavailable", "Ctrl+Z (OpenCPN's undo) after chart focus is verified; only once a point exists; confirmed by a lower point count."),
      f?.routeCreation
        ? c("routes.finish", "Finish route", "bridge", "available", "OpenCPN's FinishRoute through the plugin API; saved (two or more points) or discarded is read back.")
        : c("routes.finish", "Finish route", "keyboard", br ? "available" : "unavailable", "Escape. OpenCPN keeps routes with two or more points."),
      c("routes.cancel", "Cancel route", "none", "unavailable", "OpenCPN has no cancel for route creation; finish it and delete the route in OpenCPN's Route Manager."),
      c("routes.show", "Show route on chart", "bridge", br ? "available" : "unavailable", br ? "Fits the route into the chart view." : brWhy),
      c("nav.state", "Navigation status", "bridge", br ? "available" : "unavailable", br ? "Active route, waypoint and leg data as OpenCPN reports them." : brWhy),
      act.via === "bridge"
        ? c("nav.activate", "Start navigation", "bridge", br ? "available" : "unavailable", "OpenCPN's ActivateRoutePI through the plugin, after confirmation; confirmed by read-back.")
        : act.via === "rest"
          ? c("nav.activate", "Start navigation", "opencpn-rest", br ? "available" : "unavailable", "OpenCPN REST activate-route, confirmed by bridge read-back.")
          : c("nav.activate", "Start navigation", "native-ui", br ? "fallback" : "unavailable", `${act.why} Activate in OpenCPN; James confirms it.`),
      deact.ok
        ? c("nav.deactivate", "Stop navigation", "bridge", br ? "available" : "unavailable", "OpenCPN's ActivateRoutePI (deactivate) through the plugin, after confirmation; confirmed by read-back. The route stays saved.")
        : c("nav.deactivate", "Stop navigation", "native-ui", br ? "fallback" : "unavailable", `${f?.navigation ? deact.why : "This OpenCPN has no interface to deactivate a route from outside."} Deactivate it in OpenCPN; James confirms it. The route stays saved.`),
      c("weather.open", "Open Weather Routing", br ? "bridge" : "native-ui", "fallback", "The plugin creates its window on first use: tap its toolbar button in OpenCPN once; afterwards James can bring it forward."),
      c("weather.plan", "Plan check", "james", br ? "available" : "unavailable", "Checks GRIB coverage, boat/polar files and position from the plugins' own files."),
      c("weather.calculate", "Calculate", "native-ui", "fallback", "The plugin has no remote interface; press Compute in its window. Progress is shown by the plugin only."),
      c("weather.results", "Review results", "bridge", br ? "available" : "unavailable", "Reads routes the plugin exported (Export Route → PlannedRoutes)."),
      c("weather.save", "Save weather route", "bridge", br ? "available" : "unavailable", "Adds the exported route to OpenCPN's routes (never activates it)."),
      c("grib.inventory", "Forecast inventory", "james", br ? "available" : "unavailable", "GRIB header inventory (time, area, parameters)."),
    ];
  }

  // --- commands --------------------------------------------------------------

  command(cmd: NavCommand): Promise<NavCommandResult> {
    const key = `${cmd.clientId}:${cmd.requestId}`;
    const prior = this.recent.get(key);
    if (prior) return prior;
    const p = this.run(cmd);
    this.recent.set(key, p);
    if (this.recent.size > 200) this.recent.delete(this.recent.keys().next().value!);
    return p;
  }

  private async run(cmd: NavCommand): Promise<NavCommandResult> {
    const exclusive = ["nav.activate", "nav.deactivate", "weather.saveRoute", "routeCreation.begin", "rest.requestPin", "rest.confirmPin"].includes(cmd.op);
    if (exclusive && this.busy.has(cmd.op)) return { outcome: "failed", message: "The same action is already in progress." };
    if (exclusive) this.busy.add(cmd.op);
    try {
      return await this.exec(cmd);
    } catch (err) {
      const e = err as Error;
      if (e instanceof BridgeError) {
        if (e.kind === "timeout") return { outcome: "unknown", message: `OpenCPN did not answer in time; the outcome is unknown. ${e.message}` };
        if (e.kind === "unreachable") return { outcome: "failed", message: e.message };
        return { outcome: "failed", message: e.message, data: { code: e.code } };
      }
      this.log.warn({ area: "opencpn", op: cmd.op, error: e.message }, "Navigation command failed");
      return { outcome: "failed", message: e.message };
    } finally {
      if (exclusive) this.busy.delete(cmd.op);
      this.changed();
    }
  }

  private requireBridge(): BridgeClient {
    if (!this.bridge) throw new Error(this.bridgeState.detail ?? "The OpenCPN bridge is not configured.");
    if (this.bridgeState.state !== "connected") throw new Error(`OpenCPN is not reachable through the bridge (${this.bridgeState.state.replace("_", " ")}).`);
    return this.bridge;
  }

  private async exec(cmd: NavCommand): Promise<NavCommandResult> {
    const a = cmd.args ?? {};
    switch (cmd.op) {
      case "chart.zoom": {
        const b = this.requireBridge();
        const factor = Number(a.factor);
        if (!(factor >= 0.25 && factor <= 4) || factor === 1) return { outcome: "failed", message: "Invalid zoom factor." };
        const r = await b.post<{ ppm: number }>("/v1/canvas/zoom", { factor });
        return this.readBackViewport((vp) => Math.abs(vp.ppm - r.ppm) / r.ppm < 0.02, "Zoom");
      }
      case "chart.centerVessel": {
        const b = this.requireBridge();
        const r = await b.post<{ lat: number; lon: number }>("/v1/canvas/center-vessel");
        return this.readBackViewport((vp) => Math.abs(vp.clat - r.lat) < 1e-3 && Math.abs(vp.clon - r.lon) < 1e-3, "Centered on the vessel");
      }
      case "chart.jumpTo": {
        const b = this.requireBridge();
        const lat = Number(a.lat);
        const lon = Number(a.lon);
        if (!(Math.abs(lat) <= 85 && Math.abs(lon) <= 180)) return { outcome: "failed", message: "Invalid position." };
        const ppm = Math.max(this.nav?.viewport?.ppm ?? 0.05, 0.05);
        await b.post("/v1/canvas/jump", { lat: lat.toFixed(6), lon: lon.toFixed(6), ppm: ppm.toPrecision(6) });
        return this.readBackViewport((v) => Math.abs(v.clat - lat) < 1e-3 && Math.abs(v.clon - lon) < 1e-3, "Showing the position");
      }
      case "route.show": {
        const b = this.requireBridge();
        const guid = String(a.guid ?? "");
        const fresh = await b.routes(true);
        const route = fresh.routes.find((r) => r.guid === guid);
        if (!route?.points?.length) return { outcome: "failed", message: "OpenCPN does not list that route." };
        const box = bboxOf(route.points)!;
        const vp = this.nav?.viewport;
        const ppm = fitPpm(box, vp?.width || 1024, vp?.height || 768);
        const clat = (box.latMin + box.latMax) / 2;
        const clon = (box.lonMin + box.lonMax) / 2;
        await b.post("/v1/canvas/jump", { lat: clat.toFixed(6), lon: clon.toFixed(6), ppm: ppm.toPrecision(6) });
        return this.readBackViewport((v) => Math.abs(v.clat - clat) < 1e-3 && Math.abs(v.clon - clon) < 1e-3, `Showing ${route.name || "route"}`);
      }
      case "window.show": {
        const b = this.requireBridge();
        const name = String(a.name ?? "");
        if (!["weather_routing", "grib", "route_manager"].includes(name)) return { outcome: "failed", message: "Unknown window." };
        try {
          await b.post("/v1/windows/show", { name });
        } catch (err) {
          if (err instanceof BridgeError && err.code === "not_open") return { outcome: "fallback", message: "OpenCPN has not created that window yet.", instructions: openInstructions(name) };
          throw err;
        }
        await this.pollStatus();
        const w = this.windowState(name);
        return w?.shown ? { outcome: "confirmed", message: "The window is shown in OpenCPN." } : { outcome: "unknown", message: "Requested; OpenCPN does not report the window as shown." };
      }
      case "routeCreation.begin":
        return this.beginCreation(cmd);
      case "routeCreation.takeOver": {
        if (this.creation.phase === "idle") return { outcome: "confirmed", message: "No route is being drawn." };
        if (!cmd.confirm) return { outcome: "failed", message: "Taking over needs confirmation." };
        this.addNote(`Route drawing taken over by ${cmd.clientLabel ?? "another device"}.`);
        this.creation = { ...this.creation, holder: cmd.clientLabel ?? "Another device", holderId: cmd.clientId };
        this.creationTouched = this.clock();
        return { outcome: "confirmed", message: "You now hold route drawing." };
      }
      case "routeCreation.release": {
        if (this.creation.holderId !== cmd.clientId && !cmd.confirm) return { outcome: "failed", message: "Another device holds route drawing." };
        if (this.creation.phase !== "idle") this.endCreation("unknown", "Released without Finish. If OpenCPN is still in route mode, press Finish or Escape in OpenCPN.");
        return { outcome: "confirmed", message: "Released." };
      }
      case "routeCreation.finish":
        return this.finishCreation(cmd);
      case "chart.follow":
        return this.setFollow(a.enable === true || a.enable === 1 || a.enable === "1");
      case "input.prepare":
        return this.prepareKey(cmd);
      case "input.sent":
        return this.keySent(cmd);
      case "nav.activate":
        return this.activate(cmd);
      case "nav.deactivate":
        return this.deactivate(cmd);
      case "weather.saveRoute":
        return this.saveWeatherRoute(cmd);
      case "rest.requestPin":
        return this.restRequestPin();
      case "rest.confirmPin":
        return this.restConfirmPin(String(a.pin ?? ""));
      case "rest.forget":
        this.rest?.forget();
        this.restState = { ...this.restState, state: this.rest ? "unpaired" : "disabled" };
        return { outcome: "confirmed", message: "James forgot the OpenCPN pairing." };
      default:
        return { outcome: "failed", message: "Unknown command." };
    }
  }

  private async readBackViewport(ok: (vp: NonNullable<BridgeNavigation["viewport"]>) => boolean, label: string): Promise<NavCommandResult> {
    for (let i = 0; i < 6; i++) {
      await sleep(i === 0 ? 250 : 300);
      const n = await this.bridge!.navigation();
      this.nav = n;
      if (n.viewport && ok(n.viewport)) return { outcome: "confirmed", message: `${label}.` };
    }
    return { outcome: "requested", message: `${label}: requested; OpenCPN's chart view did not report the change yet.` };
  }

  // --- route creation ---------------------------------------------------------

  private expireLock() {
    if (this.creation.phase !== "idle" && this.clock() - this.creationTouched > LOCK_IDLE_MS) {
      this.endCreation("unknown", "Route drawing timed out after 15 minutes without changes.");
    }
  }

  private endCreation(outcome: "saved" | "discarded" | "unknown", detail: string) {
    this.creation = {
      phase: "idle",
      holder: null,
      holderId: null,
      startedAt: null,
      routeGuid: null,
      pointCount: 0,
      lastResult: { outcome, routeGuid: this.creation.routeGuid, at: this.clock(), detail },
    };
    this.routesDirty = true;
    this.changed();
  }

  /** Make OpenCPN's chart canvas the keyboard focus and verify it. */
  private async ensureCanvasFocus(): Promise<{ ok: boolean; message: string }> {
    const b = this.requireBridge();
    const s0 = await b.status();
    this.status = s0;
    if (s0.opencpn.modalDialog) return { ok: false, message: `Close the OpenCPN dialog "${s0.opencpn.modalDialog}" first.` };
    if (s0.opencpn.canvasHasFocus) return { ok: true, message: "" };
    try {
      await b.post("/v1/canvas/focus");
    } catch (err) {
      if (err instanceof BridgeError && err.code === "modal_dialog_open") return { ok: false, message: err.message };
      throw err;
    }
    for (let i = 0; i < 5; i++) {
      await sleep(80);
      const s = await b.status();
      this.status = s;
      if (s.opencpn.canvasHasFocus && !s.opencpn.modalDialog) return { ok: true, message: "" };
    }
    return {
      ok: false,
      message: `OpenCPN's chart does not have keyboard focus${this.status?.opencpn.focusWindow ? ` ("${this.status.opencpn.focusWindow}" has it)` : ""}. Tap the chart in the Advanced Desktop view or close other OpenCPN windows.`,
    };
  }

  private async beginCreation(cmd: NavCommand): Promise<NavCommandResult> {
    const b = this.requireBridge();
    if (this.creation.phase !== "idle") {
      if (this.creation.holderId === cmd.clientId) return { outcome: "failed", message: "You are already drawing a route." };
      return { outcome: "failed", message: `${this.creation.holder ?? "Another device"} is drawing a route.`, data: { lockedBy: this.creation.holder } };
    }
    const fresh = await b.routes(false);
    this.creationBaseline = new Set(fresh.routes.map((r) => r.guid));
    if (this.bridgeState.features?.routeCreation) {
      // OpenCPN 5.14+: start OpenCPN's own route tool through the plugin API, no keyboard needed.
      try {
        await b.post("/v1/route-creation/start");
      } catch (err) {
        if (err instanceof BridgeError && (err.code === "modal_dialog_open" || err.code === "already_creating")) return { outcome: "failed", message: err.message };
        throw err;
      }
      const now = this.clock();
      this.creation = { phase: "starting", holder: cmd.clientLabel ?? "James", holderId: cmd.clientId, startedAt: now, routeGuid: null, pointCount: 0, lastResult: this.creation.lastResult };
      this.creationTouched = now;
      this.addNote(`${this.creation.holder} started drawing a route.`);
      return { outcome: "requested", message: "OpenCPN is in route mode. Tap the chart to place points; the first point confirms it." };
    }
    const focus = await this.ensureCanvasFocus();
    if (!focus.ok) return { outcome: "failed", message: focus.message };
    const now = this.clock();
    this.creation = { phase: "starting", holder: cmd.clientLabel ?? "James", holderId: cmd.clientId, startedAt: now, routeGuid: null, pointCount: 0, lastResult: this.creation.lastResult };
    this.creationTouched = now;
    return { outcome: "ready", key: "route.start", message: "Chart focus verified. Sending Ctrl+R." };
  }

  private async prepareKey(cmd: NavCommand): Promise<NavCommandResult> {
    const key = String(cmd.args?.key ?? "") as NavKeyAction;
    if (!(key in NAV_KEYS) || key === "route.start") return { outcome: "failed", message: "That key is not allowed." };
    if (this.creation.phase === "idle") return { outcome: "failed", message: "No route is being drawn." };
    if (this.creation.holderId !== cmd.clientId) return { outcome: "failed", message: `${this.creation.holder ?? "Another device"} is drawing this route.` };
    if (key === "route.undoPoint" && this.creation.pointCount < 1) return { outcome: "failed", message: "There is no point to undo yet." };
    const focus = await this.ensureCanvasFocus();
    if (!focus.ok) return { outcome: "failed", message: focus.message };
    this.creationTouched = this.clock();
    return { outcome: "ready", key, message: `Chart focus verified. Sending ${NAV_KEYS[key].label}.` };
  }

  private async keySent(cmd: NavCommand): Promise<NavCommandResult> {
    const key = String(cmd.args?.key ?? "") as NavKeyAction;
    if (!(key in NAV_KEYS)) return { outcome: "failed", message: "Unknown key." };
    if (this.creation.holderId !== cmd.clientId) return { outcome: "failed", message: "You do not hold route drawing." };
    this.creationTouched = this.clock();
    if (key === "route.start") {
      this.addNote(`${this.creation.holder ?? "James"} started drawing a route.`);
      return { outcome: "requested", message: "Route mode requested. Tap the chart to place points; the first point confirms route mode." };
    }
    if (key === "route.undoPoint") {
      const before = this.creation.pointCount;
      for (let i = 0; i < 8; i++) {
        await sleep(250);
        await this.pollRoutes();
        if (this.creation.pointCount < before || this.creation.phase === "idle") return { outcome: "confirmed", message: `Point removed (${this.creation.pointCount} left).` };
      }
      return { outcome: "unknown", message: "OpenCPN did not report fewer points." };
    }
    // route.finish
    const guid = this.creation.routeGuid;
    this.creation = { ...this.creation, phase: "finishing" };
    this.changed();
    await sleep(400);
    const r = await this.requireBridge().routes(true);
    this.routes = r.routes.map(toNavRoute);
    this.routesAt = this.clock();
    const route = guid ? r.routes.find((x) => x.guid === guid) : undefined;
    if (!guid) {
      this.endCreation("discarded", "No points were placed, so OpenCPN created no route.");
      return { outcome: "confirmed", message: "Route mode ended; no route was created." };
    }
    if (!route) {
      this.endCreation("discarded", "OpenCPN discarded the route (fewer than two points).");
      return { outcome: "confirmed", message: "OpenCPN discarded the route (fewer than two points)." };
    }
    if (route.pointCount >= 2) {
      this.endCreation("saved", `OpenCPN lists ${route.name ? `"${route.name}"` : "the new route"} with ${route.pointCount} points.`);
      return { outcome: "confirmed", message: `Route finished: OpenCPN lists it with ${route.pointCount} points.`, data: { guid } };
    }
    this.endCreation("unknown", "OpenCPN still lists a route with fewer than two points; check route mode in OpenCPN.");
    return { outcome: "unknown", message: "Could not confirm that route mode ended." };
  }

  /** Finish route drawing through the plugin API (OpenCPN 5.14+) and read back what OpenCPN kept. */
  private async finishCreation(cmd: NavCommand): Promise<NavCommandResult> {
    const b = this.requireBridge();
    if (this.creation.phase === "idle") return { outcome: "failed", message: "No route is being drawn." };
    if (this.creation.holderId !== cmd.clientId) return { outcome: "failed", message: `${this.creation.holder ?? "Another device"} is drawing this route.` };
    if (!this.bridgeState.features?.routeCreation) return { outcome: "failed", message: "This OpenCPN bridge cannot finish routes; use Finish (Escape)." };
    this.creation = { ...this.creation, phase: "finishing" };
    this.changed();
    let r: { finished: boolean; guid: string; saved: boolean; route: BridgeRoute | null };
    try {
      r = await b.post("/v1/route-creation/finish");
    } catch (err) {
      this.endCreation("unknown", "The finish request got no answer; check OpenCPN's route list.");
      if (err instanceof BridgeError && err.kind !== "timeout" && err.kind !== "unreachable") return { outcome: "failed", message: err.message };
      return { outcome: "unknown", message: "OpenCPN did not answer; the route may or may not have been finished. Check the route list." };
    }
    const fresh = await b.routes(true);
    this.routes = fresh.routes.map(toNavRoute);
    this.routesAt = this.clock();
    const route = r.guid ? fresh.routes.find((x) => x.guid === r.guid) : undefined;
    if (r.saved && route) {
      this.endCreation("saved", `OpenCPN lists ${route.name ? `"${route.name}"` : "the new route"} with ${route.pointCount} points.`);
      return { outcome: "confirmed", message: `Route finished: OpenCPN lists it with ${route.pointCount} points.`, data: { guid: route.guid } };
    }
    if (r.guid) {
      this.endCreation("discarded", "OpenCPN discarded the route (fewer than two points).");
      return { outcome: "confirmed", message: "OpenCPN discarded the route (fewer than two points)." };
    }
    this.endCreation("discarded", "No points were placed, so OpenCPN created no route.");
    return { outcome: "confirmed", message: "Route mode ended; no route was created." };
  }

  private async setFollow(enable: boolean): Promise<NavCommandResult> {
    const b = this.requireBridge();
    if (!this.bridgeState.features?.follow) return { outcome: "failed", message: "This OpenCPN bridge cannot change follow mode; use OpenCPN's follow button." };
    await b.post("/v1/canvas/follow", { enable: enable ? 1 : 0 });
    const n = await b.navigation();
    this.nav = n;
    this.changed();
    if (n.follow === enable) return { outcome: "confirmed", message: enable ? "OpenCPN follows the vessel." : "Follow mode is off." };
    return { outcome: "unknown", message: "OpenCPN does not report the follow mode as requested." };
  }

  // --- navigation --------------------------------------------------------------

  private async activate(cmd: NavCommand): Promise<NavCommandResult> {
    const b = this.requireBridge();
    const guid = String(cmd.args?.guid ?? "");
    if (!cmd.confirm) return { outcome: "failed", message: "Starting navigation needs explicit confirmation." };
    if (this.creation.phase !== "idle") return { outcome: "failed", message: "Finish drawing the route first." };
    const fresh = await b.routes(true);
    const route = fresh.routes.find((r) => r.guid === guid);
    if (!route) return { outcome: "failed", message: "OpenCPN does not list that route." };
    if (route.pointCount < 2) return { outcome: "failed", message: "The route needs at least two points." };
    if (nz(fresh.activeRouteGuid) === guid) return { outcome: "confirmed", message: `${route.name || "Route"} is already active in OpenCPN.` };
    const can = this.activation();
    const other = nz(fresh.activeRouteGuid);
    if (can.via && other) {
      const name = fresh.routes.find((r) => r.guid === other)?.name;
      return { outcome: "failed", message: `${name ? `“${name}”` : "Another route"} is active in OpenCPN. Stop it first; James does not replace an active route.` };
    }
    if (can.via === "bridge") return this.activateViaBridge(b, guid, route.name, cmd);
    if (!can.via) {
      this.awaiting = { kind: "activate", guid, until: this.clock() + AWAIT_NATIVE_MS };
      return {
        outcome: "fallback",
        message: `${can.why} Activate the route in OpenCPN; James will show it as active once OpenCPN reports it.`,
        instructions: [
          "Open the Advanced Desktop view (or use the chart here in interactive mode).",
          `Long-press or right-click a leg of "${route.name || "the route"}" on the chart.`,
          "Choose “Activate Route”. OpenCPN may ask to start from the nearest point.",
          "James confirms here once OpenCPN reports the route active.",
        ],
        data: { awaiting: guid },
      };
    }
    this.pending = { op: "nav.activate", startedAt: this.clock(), holder: cmd.clientLabel ?? null };
    this.changed();
    try {
      let result: number;
      try {
        result = await this.rest!.activateRoute(guid);
      } catch (err) {
        const e = err as RestError;
        // A lost reply does not mean nothing happened: read back before answering.
        const after = await b.navigation().catch(() => null);
        if (after && nz(after.activeRouteGuid) === guid) return { outcome: "confirmed", message: `OpenCPN reports ${route.name || "the route"} active.` };
        return { outcome: "unknown", message: `${e.message}. OpenCPN may or may not have activated the route; check the status before trying again.` };
      }
      if (result === 5) {
        this.restState = { ...this.restState, state: "unpaired" };
        return { outcome: "failed", message: "OpenCPN no longer accepts James's key and shows a PIN. Pair again under More → OpenCPN connection." };
      }
      if (result !== 0) return { outcome: "failed", message: `OpenCPN refused: ${REST_RESULT[result] ?? result}.` };
      for (let i = 0; i < 12; i++) {
        await sleep(400);
        const n = await b.navigation();
        this.nav = n;
        if (nz(n.activeRouteGuid) === guid) {
          this.routesDirty = true;
          this.log.info({ area: "opencpn", op: "nav.activate", route: guid }, "Route activated (confirmed by OpenCPN)");
          return { outcome: "confirmed", message: `Navigation active: OpenCPN reports ${route.name || "the route"} active.` };
        }
      }
      return { outcome: "unknown", message: "OpenCPN accepted the request but does not report the route as active. Check OpenCPN before trying again." };
    } finally {
      this.pending = null;
    }
  }

  private async activateViaBridge(b: BridgeClient, guid: string, name: string, cmd: NavCommand): Promise<NavCommandResult> {
    this.pending = { op: "nav.activate", startedAt: this.clock(), holder: cmd.clientLabel ?? null };
    this.changed();
    try {
      try {
        await b.post("/v1/navigation/activate", { guid });
      } catch (err) {
        if (err instanceof BridgeError && (err.kind === "timeout" || err.kind === "unreachable")) {
          // A lost reply does not mean nothing happened: read back before answering.
          const after = await b.navigation().catch(() => null);
          if (after && nz(after.activeRouteGuid) === guid) return { outcome: "confirmed", message: `OpenCPN reports ${name || "the route"} active.` };
          return { outcome: "unknown", message: "OpenCPN did not answer; the route may or may not be active. Check the status before trying again." };
        }
        if (err instanceof BridgeError && err.code === "navigation_commands_disabled") void this.pollStatus().catch(() => undefined);
        throw err;
      }
      const n = await b.navigation();
      this.nav = n;
      this.routesDirty = true;
      if (nz(n.activeRouteGuid) === guid) {
        this.log.info({ area: "opencpn", op: "nav.activate", route: guid, via: "bridge" }, "Route activated (confirmed by OpenCPN)");
        return { outcome: "confirmed", message: `Navigation active: OpenCPN reports ${name || "the route"} active.` };
      }
      return { outcome: "unknown", message: "OpenCPN accepted the request but does not report the route as active. Check OpenCPN before trying again." };
    } finally {
      this.pending = null;
      this.changed();
    }
  }

  private async deactivate(cmd: NavCommand): Promise<NavCommandResult> {
    const b = this.requireBridge();
    if (!cmd.confirm) return { outcome: "failed", message: "Stopping navigation needs explicit confirmation." };
    const n = await b.navigation();
    this.nav = n;
    const guid = nz(n.activeRouteGuid);
    if (!guid) return { outcome: "confirmed", message: "OpenCPN reports no active route." };
    // Only stop the route the user saw as active.
    const seen = typeof cmd.args?.guid === "string" ? cmd.args.guid : null;
    if (seen && seen !== guid) return { outcome: "failed", message: "A different route is active now in OpenCPN; check the status and try again." };
    if (this.bridgeNavigation().ok) {
      this.pending = { op: "nav.deactivate", startedAt: this.clock(), holder: cmd.clientLabel ?? null };
      this.changed();
      try {
        try {
          await b.post("/v1/navigation/deactivate", { guid });
        } catch (err) {
          if (err instanceof BridgeError && (err.kind === "timeout" || err.kind === "unreachable")) {
            const after = await b.navigation().catch(() => null);
            if (after && !nz(after.activeRouteGuid)) return { outcome: "confirmed", message: "OpenCPN reports no active route. The route stays saved." };
            return { outcome: "unknown", message: "OpenCPN did not answer; navigation may still be active. Check the status before trying again." };
          }
          throw err;
        }
        const after = await b.navigation();
        this.nav = after;
        this.routesDirty = true;
        if (nz(after.activeRouteGuid) !== guid) {
          this.log.info({ area: "opencpn", op: "nav.deactivate", route: guid, via: "bridge" }, "Route deactivated (confirmed by OpenCPN)");
          return { outcome: "confirmed", message: "Navigation stopped: OpenCPN reports no active route. The route stays saved." };
        }
        return { outcome: "unknown", message: "OpenCPN still reports the route as active. Check OpenCPN." };
      } finally {
        this.pending = null;
        this.changed();
      }
    }
    this.awaiting = { kind: "deactivate", guid, until: this.clock() + AWAIT_NATIVE_MS };
    return {
      outcome: "fallback",
      message: `${this.bridgeState.features?.navigation ? this.bridgeNavigation().why : "This OpenCPN offers no interface to stop navigation from outside."} Stop it in OpenCPN; James confirms it here. The route stays saved.`,
      instructions: [
        "Open the Advanced Desktop view (or use the chart here in interactive mode).",
        "Long-press or right-click the active route on the chart.",
        "Choose “Deactivate Route”. The route itself is kept.",
        "James shows “No active route” once OpenCPN reports it.",
      ],
      data: { awaiting: guid },
    };
  }

  // --- weather -------------------------------------------------------------------

  async weatherOverview(): Promise<WeatherOverview> {
    const b = this.requireBridge();
    return this.weather.overview(b, this.windowState("weather_routing"), this.routes);
  }

  async weatherPlanCheck(plan: WeatherPlanInput) {
    const o = await this.weatherOverview();
    const fix = this.nav?.fix ?? null;
    return { checks: planChecks(o, plan, fix, this.clock()), overview: o };
  }

  private async saveWeatherRoute(cmd: NavCommand): Promise<NavCommandResult> {
    const b = this.requireBridge();
    const file = String(cmd.args?.file ?? "");
    if (!/^[^/\\]+\.gpx$/i.test(file)) return { outcome: "failed", message: "Invalid file." };
    const p = await this.weather.planned(b, file);
    if (!p || p.points.length < 2) return { outcome: "failed", message: "The export contains no usable route." };
    const fresh = await b.routes(false);
    const existing = fresh.routes.find((r) => r.name === p.name);
    if (existing) return { outcome: "confirmed", message: "This weather route is already in OpenCPN.", data: { guid: existing.guid } };
    const desc = [`Weather Routing export (${file}).`, p.departure ? `Planned departure ${new Date(p.departure).toISOString().slice(0, 16)}Z.` : "", "Saved by James; not activated."]
      .filter(Boolean)
      .join(" ");
    const r = await b.post<{ imported: boolean; route: BridgeRoute }>("/v1/routes/import", {
      name: p.name,
      start: p.start,
      end: p.end,
      description: desc,
      pt: p.points.map((x) => `${x.lat.toFixed(6)}|${x.lon.toFixed(6)}|${x.name.replace(/\|/g, "/")}|${x.time ?? ""}`),
    });
    this.routesDirty = true;
    if (!r.imported || !r.route?.guid) return { outcome: "unknown", message: "OpenCPN did not confirm the route." };
    this.log.info({ area: "opencpn", op: "weather.saveRoute", route: r.route.guid }, "Weather route saved to OpenCPN");
    return { outcome: "confirmed", message: `Saved to OpenCPN as “${r.route.name}” (${r.route.pointCount} points). It is not active.`, data: { guid: r.route.guid } };
  }

  // --- REST pairing --------------------------------------------------------------

  private async restRequestPin(): Promise<NavCommandResult> {
    if (!this.rest) return { outcome: "failed", message: "OpenCPN REST is not enabled in the James configuration." };
    const r = await this.rest.requestPin();
    if (r.result === 0) {
      return { outcome: "failed", message: "OpenCPN accepted an unpaired key, which is unexpected. Pairing aborted." };
    }
    if (r.result !== 5) return { outcome: "failed", message: `OpenCPN answered: ${REST_RESULT[r.result] ?? r.result}.` };
    this.restPinFingerprint = r.fingerprint256;
    this.restState = { ...this.restState, state: "pairing", detail: null };
    return {
      outcome: "requested",
      message: "OpenCPN shows a four-digit PIN on its screen. Enter it here.",
      data: { fingerprint: r.fingerprint256 },
    };
  }

  private async restConfirmPin(pin: string): Promise<NavCommandResult> {
    if (!this.rest || !this.restPinFingerprint) return { outcome: "failed", message: "Request a PIN first." };
    try {
      await this.rest.confirmPin(pin, this.restPinFingerprint);
    } catch (err) {
      return { outcome: "failed", message: (err as Error).message };
    }
    this.restPinFingerprint = null;
    this.restState = { ...this.restState, state: "paired", detail: null };
    this.log.info({ area: "opencpn" }, "Paired with OpenCPN REST server");
    return { outcome: "confirmed", message: "Paired with OpenCPN." };
  }

  async openCpnLog(lines: number) {
    return this.requireBridge().log(lines);
  }
}

function toNavRoute(r: BridgeRoute): NavRoute {
  const points = (r.points ?? []).map((p) => ({ guid: p.guid, name: p.name, lat: p.lat, lon: p.lon, active: p.active, time: p.time }));
  return {
    guid: r.guid,
    name: r.name,
    start: r.start,
    end: r.end,
    description: r.description,
    active: r.active,
    visible: r.visible,
    pointCount: r.pointCount,
    points,
    distanceNm: routeLengthNm(points),
    weatherRouting: isWeatherRoutingName(r.name),
  };
}

function openInstructions(name: string): string[] {
  switch (name) {
    case "weather_routing":
      return ["In OpenCPN, tap the Weather Routing toolbar button once (sailboat with wind icon).", "After that James can bring the window forward."];
    case "grib":
      return ["In OpenCPN, tap the GRIB toolbar button once.", "After that James can bring the window forward."];
    default:
      return ["In OpenCPN, open Route & Mark Manager from the toolbar once."];
  }
}
