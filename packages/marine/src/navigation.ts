/**
 * Experimental OpenCPN navigation integration — shared types and pure helpers
 * (browser + server). OpenCPN stays the authority for routes and navigation
 * state; these types only describe what James read back from it.
 *
 * Units on the wire: positions in decimal degrees, distances in nautical
 * miles, speeds in knots, angles in degrees (true), times in epoch ms. These
 * are OpenCPN's own units for route guidance, kept as-is to avoid any
 * conversion between what OpenCPN shows and what James shows.
 */

// ---------------------------------------------------------------------------
// Capabilities
// ---------------------------------------------------------------------------

export type NavCapabilityId =
  | "chart.view"
  | "chart.zoom"
  | "chart.center"
  | "chart.follow"
  | "routes.list"
  | "routes.create"
  | "routes.undoPoint"
  | "routes.finish"
  | "routes.cancel"
  | "routes.show"
  | "nav.state"
  | "nav.activate"
  | "nav.deactivate"
  | "weather.open"
  | "weather.plan"
  | "weather.calculate"
  | "weather.results"
  | "weather.save"
  | "grib.inventory";

/** How a capability is implemented. */
export type NavMechanism =
  | "bridge" // james_bridge_pi plugin API (authoritative read-back)
  | "opencpn-rest" // OpenCPN ≥ 5.10 REST server
  | "keyboard" // verified OpenCPN shortcut through the browser's noVNC connection
  | "native-ui" // the user performs the step in OpenCPN's own UI; James guides and verifies
  | "james" // implemented in James itself (from real data read from OpenCPN/plugins)
  | "none";

export interface NavCapability {
  id: NavCapabilityId;
  label: string;
  mechanism: NavMechanism;
  /** available = works natively in James; fallback = guided native OpenCPN step; unavailable = cannot be done. */
  status: "available" | "fallback" | "unavailable";
  detail: string;
}

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

export interface NavRoutePoint {
  guid: string;
  name: string;
  lat: number;
  lon: number;
  active: boolean;
  /** Waypoint time from OpenCPN (creation time, or the forecast time for weather routing exports). */
  time: number | null;
}

export interface NavRoute {
  guid: string;
  name: string;
  start: string;
  end: string;
  description: string;
  active: boolean;
  visible: boolean;
  pointCount: number;
  points: NavRoutePoint[];
  /** Great-circle sum over the legs, NM. Null when fewer than two points. */
  distanceNm: number | null;
  /** True when the name follows the Weather Routing plugin's export pattern (WXRoute_…). Heuristic. */
  weatherRouting: boolean;
}

export type BridgeLinkState = "disabled" | "not_configured" | "connecting" | "connected" | "unreachable" | "auth_failed" | "error";
export type RestLinkState = "disabled" | "not_configured" | "unpaired" | "pairing" | "paired" | "unreachable" | "error";

export interface NavWindowState {
  exists: boolean;
  shown: boolean;
  active: boolean;
}

export interface NavFix {
  lat: number;
  lon: number;
  sogKn: number | null;
  cogDeg: number | null;
  /** When OpenCPN last delivered this fix to the bridge (epoch ms). */
  receivedAt: number;
  /** GNSS fix time reported by OpenCPN (epoch ms) or null. */
  fixTime: number | null;
}

export interface NavLeg {
  xteNm: number | null;
  btwDeg: number | null;
  dtwNm: number | null;
  waypointName: string;
  arrival: boolean;
  receivedAt: number;
}

export interface NavViewport {
  clat: number;
  clon: number;
  ppm: number;
  width: number;
  height: number;
  rotation: number;
}

export type RouteCreationPhase = "idle" | "starting" | "drawing" | "finishing";

export interface RouteCreationState {
  phase: RouteCreationPhase;
  /** Label of the James client that holds the route-creation lock. */
  holder: string | null;
  holderId: string | null;
  startedAt: number | null;
  /** GUID of the route OpenCPN is building (appears after the first tap). */
  routeGuid: string | null;
  pointCount: number;
  /** Result of the last finished creation. */
  lastResult: null | { outcome: "saved" | "discarded" | "unknown"; routeGuid: string | null; at: number; detail: string };
}

export interface NavEvent {
  seq: number;
  at: number;
  id: string;
  text: string;
}

/** What the connected james_bridge_pi can do (bridge ≥ 0.2 on OpenCPN ≥ 5.14). */
export interface BridgeFeatures {
  /** Start/finish route drawing through OpenCPN's plugin API (no keyboard shortcuts). */
  routeCreation: boolean;
  /** Activate/deactivate routes through OpenCPN's plugin API. */
  navigation: boolean;
  /** The boat owner's opt-in inside the plugin (file "navigation-commands"). */
  navigationCommandsEnabled: boolean;
  /** Read and set the chart's follow-vessel mode. */
  follow: boolean;
}

export interface NavigationState {
  enabled: boolean;
  serverTime: number;
  navigationCommands: "disabled" | "enabled";
  bridge: { state: BridgeLinkState; detail: string | null; version: string | null; instance: string | null; lastOkAt: number | null; features: BridgeFeatures | null };
  rest: { state: RestLinkState; detail: string | null; version: string | null };
  opencpn: {
    /** null = unknown (no bridge). */
    available: boolean | null;
    version: string | null;
    canvasHasFocus: boolean | null;
    appActive: boolean | null;
    modalDialog: string | null;
    windows: Record<string, NavWindowState>;
    /** Set when the bridge instance changed (OpenCPN restarted) while James was running. */
    restartedAt: number | null;
  };
  routes: NavRoute[] | null;
  routesAt: number | null;
  /** Active route as confirmed by OpenCPN (bridge read-back), never assumed. */
  active: null | { routeGuid: string; routeName: string; waypointGuid: string | null; waypointName: string | null; confirmedAt: number };
  leg: NavLeg | null;
  fix: NavFix | null;
  viewport: NavViewport | null;
  /** OpenCPN's follow-vessel mode for the chart, null when unknown. */
  follow: boolean | null;
  routeCreation: RouteCreationState;
  events: NavEvent[];
  pending: null | { op: string; startedAt: number; holder: string | null };
  capabilities: NavCapability[];
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

export type NavCommandOp =
  | "chart.zoom"
  | "chart.centerVessel"
  | "chart.jumpTo"
  | "route.show"
  | "input.prepare"
  | "input.sent"
  | "routeCreation.begin"
  | "routeCreation.takeOver"
  | "routeCreation.release"
  | "routeCreation.finish"
  | "chart.follow"
  | "nav.activate"
  | "nav.deactivate"
  | "window.show"
  | "weather.saveRoute"
  | "rest.requestPin"
  | "rest.confirmPin"
  | "rest.forget";

export interface NavCommand {
  op: NavCommandOp;
  /** Idempotency key: a repeated request with the same id returns the first result. */
  requestId: string;
  /** Browser tab id (random, per tab) and a human label for lock ownership. */
  clientId: string;
  clientLabel?: string;
  /** Explicit confirmation for navigation-changing ops. */
  confirm?: boolean;
  args?: Record<string, unknown>;
}

/** Keys the browser may send to OpenCPN, each tied to a shortcut verified on 5.8.4 (undo also on 5.14.2). With the 5.14 bridge only route.undoPoint is used. */
export type NavKeyAction = "route.start" | "route.finish" | "route.undoPoint";

/** X11 keysyms the browser sends for each action (noVNC sendKey); modifiers are pressed around the key. */
export const NAV_KEYS: Record<NavKeyAction, { label: string; ctrl: boolean; keysym: number; code: string }> = {
  "route.start": { label: "Ctrl+R (start route)", ctrl: true, keysym: 0x72, code: "KeyR" },
  "route.finish": { label: "Escape (finish route)", ctrl: false, keysym: 0xff1b, code: "Escape" },
  "route.undoPoint": { label: "Ctrl+Z (undo last point)", ctrl: true, keysym: 0x7a, code: "KeyZ" },
};

export interface NavCommandResult {
  /** confirmed = OpenCPN read-back matches; requested = sent, no read-back expected; fallback = do it in OpenCPN (instructions); failed; unknown = outcome could not be verified. */
  outcome: "confirmed" | "requested" | "ready" | "fallback" | "failed" | "unknown";
  message: string;
  /** For "ready": the key action the browser may now send. */
  key?: NavKeyAction;
  instructions?: string[];
  data?: Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// Geometry helpers
// ---------------------------------------------------------------------------

const R_NM = 3440.065; // mean Earth radius in nautical miles
const rad = (d: number) => (d * Math.PI) / 180;

/** Great-circle distance in NM. */
export function distanceNm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const dLat = rad(lat2 - lat1);
  const dLon = rad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R_NM * Math.asin(Math.min(1, Math.sqrt(a)));
}

export function routeLengthNm(points: { lat: number; lon: number }[]): number | null {
  if (points.length < 2) return null;
  let d = 0;
  for (let i = 1; i < points.length; i++) d += distanceNm(points[i - 1]!.lat, points[i - 1]!.lon, points[i]!.lat, points[i]!.lon);
  return d;
}

/** OpenCPN Weather Routing plugin export names: "WXRoute_MM-DD-YY_HH-MM_<start>_<end>" (1.15.x). */
export function isWeatherRoutingName(name: string): boolean {
  return /^WXRoute_\d{2}-\d{2}-\d{2}_\d{2}-\d{2}_/.test(name);
}

/**
 * Remaining distance along the active route: distance to the active
 * waypoint (as reported by OpenCPN) plus the legs after it. Null if the
 * active waypoint is not part of the route or DTW is unknown.
 */
export function remainingRouteNm(route: NavRoute, activeWaypointGuid: string | null, dtwNm: number | null): number | null {
  if (!activeWaypointGuid || dtwNm === null || !Number.isFinite(dtwNm)) return null;
  const i = route.points.findIndex((p) => p.guid === activeWaypointGuid);
  if (i < 0) return null;
  const rest = routeLengthNm(route.points.slice(i)) ?? 0;
  return dtwNm + rest;
}

/** ETA at constant current SOG. Null below 0.5 kn (would be meaningless). */
export function etaAtSog(remainingNm: number | null, sogKn: number | null, now: number): number | null {
  if (remainingNm === null || sogKn === null || !Number.isFinite(sogKn) || sogKn < 0.5) return null;
  return now + (remainingNm / sogKn) * 3600_000;
}

export interface BBox {
  latMin: number;
  latMax: number;
  lonMin: number;
  lonMax: number;
}

export function bboxOf(points: { lat: number; lon: number }[]): BBox | null {
  if (!points.length) return null;
  const b = { latMin: 90, latMax: -90, lonMin: 180, lonMax: -180 };
  for (const p of points) {
    b.latMin = Math.min(b.latMin, p.lat);
    b.latMax = Math.max(b.latMax, p.lat);
    b.lonMin = Math.min(b.lonMin, p.lon);
    b.lonMax = Math.max(b.lonMax, p.lon);
  }
  return b;
}

/** OpenCPN view scale (pixels per metre) that fits a bbox into a viewport, with a margin. */
export function fitPpm(b: BBox, width: number, height: number, margin = 0.75): number {
  const midLat = (b.latMin + b.latMax) / 2;
  const mx = Math.max(200, (b.lonMax - b.lonMin) * 111_320 * Math.cos(rad(midLat)));
  const my = Math.max(200, (b.latMax - b.latMin) * 110_574);
  const ppm = Math.min((width * margin) / mx, (height * margin) / my);
  return Math.min(Math.max(ppm, 1e-6), 50);
}

// ---------------------------------------------------------------------------
// Weather routing
// ---------------------------------------------------------------------------

/**
 * Suggested constraint presets. Every value maps to a field of the Weather
 * Routing plugin's Configuration dialog (label as shown in the plugin, 1.15.x)
 * and its XML attribute. They are planning starting points chosen by James,
 * not safety limits: the plugin applies them to forecast data that can be wrong.
 */
export interface WeatherPresetField {
  key: "MaxTrueWindKnots" | "MaxApparentWindKnots" | "MaxSwellMeters" | "MaxDivertedCourse" | "DetectLand";
  label: string;
  unit: string;
}

export const WEATHER_PRESET_FIELDS: WeatherPresetField[] = [
  { key: "MaxTrueWindKnots", label: "Max True Wind", unit: "kn" },
  { key: "MaxApparentWindKnots", label: "Max Apparent Wind", unit: "kn" },
  { key: "MaxSwellMeters", label: "Max Swell", unit: "m" },
  { key: "MaxDivertedCourse", label: "Max Diverted Course", unit: "°" },
  { key: "DetectLand", label: "Detect Land", unit: "" },
];

export type WeatherPresetId = "comfort" | "balanced" | "performance";

export const WEATHER_PRESETS: { id: WeatherPresetId; label: string; description: string; values: Record<WeatherPresetField["key"], number | boolean> }[] = [
  {
    id: "comfort",
    label: "Comfort",
    description: "Lighter conditions, smaller swell, avoids large detours.",
    values: { MaxTrueWindKnots: 20, MaxApparentWindKnots: 22, MaxSwellMeters: 2, MaxDivertedCourse: 90, DetectLand: true },
  },
  {
    id: "balanced",
    label: "Balanced",
    description: "Moderate limits for a typical coastal passage.",
    values: { MaxTrueWindKnots: 25, MaxApparentWindKnots: 28, MaxSwellMeters: 3, MaxDivertedCourse: 100, DetectLand: true },
  },
  {
    id: "performance",
    label: "Performance",
    description: "Accepts stronger wind and swell for a faster passage.",
    values: { MaxTrueWindKnots: 30, MaxApparentWindKnots: 35, MaxSwellMeters: 4, MaxDivertedCourse: 120, DetectLand: true },
  },
];

export interface WeatherOverview {
  at: number;
  bridge: boolean;
  plugin: { window: NavWindowState | null; configFound: boolean };
  grib: { files: GribFileSummary[]; error: string | null };
  boats: { name: string; polars: { file: string; found: boolean }[]; valid: boolean }[];
  polars: string[];
  positions: { name: string; lat: number; lon: number }[];
  configurations: { start: string; end: string; startDate: string; startTime: string; boat: string; values: Record<string, string> }[];
  planned: PlannedWeatherRoute[];
  errors: string[];
}

export interface WeatherPlanInput {
  from: { lat: number; lon: number; label: string };
  to: { lat: number; lon: number; label: string };
  departure: number;
  /** User's own estimate of average boat speed, only used to size the forecast window check. */
  expectedSpeedKn: number;
  preset: WeatherPresetId;
}

export interface GribFileSummary {
  name: string;
  size: number;
  mtime: number;
  /** "ok" = parsed; "compressed" = bzip2 (not inspected); "error" = could not parse. */
  status: "ok" | "compressed" | "error";
  detail: string | null;
  edition: number | null;
  centre: string | null;
  /** Reference (model run) time, epoch ms. */
  referenceTimes: number[];
  validFrom: number | null;
  validTo: number | null;
  bbox: BBox | null;
  parameters: string[];
  messages: number;
}

export interface WeatherCheck {
  id: string;
  label: string;
  state: "ok" | "warn" | "fail" | "unknown";
  detail: string;
}

export interface PlannedWeatherRoute {
  file: string;
  name: string;
  start: string;
  end: string;
  /** Times come from the plugin's export (see parsePlannedGpx); null where the export does not record one. */
  points: { lat: number; lon: number; time: number | null; name: string; legSpeedKn: number | null }[];
  distanceNm: number | null;
  /** Planned departure (opencpn:planned_departure, UTC). */
  departure: number | null;
  /**
   * Time at the last computed position. The export does not store it directly; it is derived from
   * the last leg's recorded speed and length, which is how the plugin computed that speed.
   */
  arrival: number | null;
  durationH: number | null;
  avgSpeedKn: number | null;
  maxLegSpeedKn: number | null;
  /** GUID of a route in OpenCPN with the same GUID or name, if it was already saved. */
  savedRouteGuid: string | null;
  mtime: number;
  warnings: string[];
}

/** Summaries derived from an exported Weather Routing GPX. */
export function summarisePlanned(points: { lat: number; lon: number; time: number | null; legSpeedKn: number | null }[], departure: number | null) {
  const distance = routeLengthNm(points);
  const timed = points.map((p, i) => ({ t: p.time, i })).filter((x): x is { t: number; i: number } => x.t !== null && Number.isFinite(x.t));
  const dep = departure ?? (timed.length ? timed[0]!.t : null);
  const last = timed.length > 1 ? timed[timed.length - 1]! : null;
  const arrival = last ? last.t : null;
  const durationH = dep !== null && arrival !== null && arrival > dep ? (arrival - dep) / 3600_000 : null;
  // Average over the stretch that has times (the destination marker usually has none).
  const timedDistance = last ? routeLengthNm(points.slice(timed[0]!.i, last.i + 1)) : null;
  let maxLeg: number | null = null;
  for (const p of points) if (p.legSpeedKn !== null && Number.isFinite(p.legSpeedKn)) maxLeg = maxLeg === null ? p.legSpeedKn : Math.max(maxLeg, p.legSpeedKn);
  return {
    distanceNm: distance,
    departure: dep,
    arrival,
    durationH,
    avgSpeedKn: timedDistance !== null && durationH ? timedDistance / durationH : null,
    maxLegSpeedKn: maxLeg,
  };
}

/** Does the GRIB set cover a bbox and a time window? */
export function gribCovers(files: GribFileSummary[], area: BBox, from: number, to: number): { area: boolean; time: boolean; file: GribFileSummary | null } {
  let best: { area: boolean; time: boolean; file: GribFileSummary | null } = { area: false, time: false, file: null };
  for (const f of files) {
    if (f.status !== "ok" || !f.bbox || f.validFrom === null || f.validTo === null) continue;
    const a = containsBBox(f.bbox, area);
    const t = f.validFrom <= from && f.validTo >= to;
    if (a && t) return { area: true, time: true, file: f };
    if (!best.file || Number(a) + Number(t) > Number(best.area) + Number(best.time)) best = { area: a, time: t, file: f };
  }
  return best;
}

function normLon(l: number): number {
  let x = ((l + 180) % 360 + 360) % 360 - 180;
  if (x === -180 && l > 0) x = 180;
  return x;
}

export function containsBBox(outer: BBox, inner: BBox): boolean {
  if (inner.latMin < outer.latMin || inner.latMax > outer.latMax) return false;
  const oMin = normLon(outer.lonMin);
  const oMax = normLon(outer.lonMax);
  const inside = (lon: number) => {
    const l = normLon(lon);
    return oMin <= oMax ? l >= oMin && l <= oMax : l >= oMin || l <= oMax; // grids crossing 180°
  };
  if (outer.lonMax - outer.lonMin >= 359) return true;
  return inside(inner.lonMin) && inside(inner.lonMax);
}

/** Pushed on the existing /api/v1/stream WebSocket when the experiment is enabled. */
export interface NavStreamMessage {
  type: "opencpn";
  state: NavigationState;
}
