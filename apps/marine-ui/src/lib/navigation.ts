/**
 * Browser side of the experimental Navigation view: OpenCPN state pushed by
 * the James server over the existing /api/v1/stream WebSocket, and commands
 * sent to /api/v1/opencpn/command. Nothing here talks to OpenCPN directly.
 */
import { useSyncExternalStore } from "react";
import type { NavCommand, NavCommandOp, NavCommandResult, NavigationState, WeatherOverview, WeatherPlanInput, WeatherCheck } from "@james/marine";
import { ApiError } from "./api";

class NavStore {
  state: NavigationState | null = null;
  /** Browser time the last state arrived. */
  receivedAt: number | null = null;
  /** True while the stream that delivers state is down. */
  linkDown = true;
  private listeners = new Set<() => void>();
  version = 0;

  receive(s: NavigationState) {
    this.state = s;
    this.receivedAt = Date.now();
    this.linkDown = false;
    this.emit();
  }
  setLinkDown(down: boolean) {
    if (this.linkDown === down) return;
    this.linkDown = down;
    this.emit();
  }
  subscribe(cb: () => void) {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }
  private emit() {
    this.version++;
    for (const l of this.listeners) l();
  }
}

export const navStore = new NavStore();

export function useNavState() {
  useSyncExternalStore(
    (cb) => navStore.subscribe(cb),
    () => navStore.version,
  );
  return { state: navStore.state, linkDown: navStore.linkDown, receivedAt: navStore.receivedAt };
}

// --- client identity (per browser tab) ----------------------------------------

function tabId(): string {
  try {
    let id = sessionStorage.getItem("james.nav.client");
    if (!id) {
      id = crypto.getRandomValues(new Uint32Array(2)).join("-");
      sessionStorage.setItem("james.nav.client", id);
    }
    return id;
  } catch {
    return "tab-" + Math.random().toString(36).slice(2);
  }
}
export const clientId = typeof window !== "undefined" ? tabId() : "server";

export function deviceLabel(): string {
  const ua = navigator.userAgent;
  const kind = /iPad|Macintosh.*Mobile/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1) ? "iPad" : /iPhone/.test(ua) ? "iPhone" : /Android/.test(ua) ? "Android" : "Browser";
  return `${kind} ${clientId.slice(-4)}`;
}

let seq = 0;
function requestId() {
  return `${Date.now().toString(36)}-${(seq++).toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

async function post<T>(url: string, body: unknown): Promise<T> {
  const res = await fetch(url, { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = (await res.json().catch(() => ({}))) as { message?: string };
  if (!res.ok) throw new ApiError(res.status, data.message ?? `HTTP ${res.status}`);
  return data as T;
}

/**
 * Send a navigation command. A lost reply is reported as "unknown", never as
 * success or failure, because the server may have acted on it.
 */
export async function navCommand(op: NavCommandOp, args: Record<string, unknown> = {}, opts: { confirm?: boolean; requestId?: string } = {}): Promise<NavCommandResult> {
  const cmd: NavCommand = { op, requestId: opts.requestId ?? requestId(), clientId, clientLabel: deviceLabel(), confirm: opts.confirm, args };
  try {
    return await post<NavCommandResult>("/api/v1/opencpn/command", cmd);
  } catch (err) {
    if (err instanceof ApiError) return { outcome: "failed", message: err.message };
    return { outcome: "unknown", message: "The connection to James was lost before an answer arrived. Check the status before trying again." };
  }
}

export const navApi = {
  weather: async (): Promise<WeatherOverview> => {
    const res = await fetch("/api/v1/opencpn/weather", { credentials: "same-origin" });
    const data = (await res.json().catch(() => ({}))) as WeatherOverview & { message?: string };
    if (!res.ok) throw new ApiError(res.status, data.message ?? `HTTP ${res.status}`);
    return data;
  },
  check: (plan: WeatherPlanInput) => post<{ checks: WeatherCheck[]; overview: WeatherOverview }>("/api/v1/opencpn/weather/check", plan),
};

// --- formatting ------------------------------------------------------------------

export const fmtNm = (v: number | null | undefined, d = 1) => (v === null || v === undefined || !Number.isFinite(v) ? "—" : `${v.toFixed(v < 10 ? Math.max(d, 2) : d)} NM`);
export const fmtDeg = (v: number | null | undefined) => (v === null || v === undefined || !Number.isFinite(v) ? "—" : `${String(Math.round(((v % 360) + 360) % 360)).padStart(3, "0")}°`);
export const fmtKn = (v: number | null | undefined) => (v === null || v === undefined || !Number.isFinite(v) ? "—" : `${v.toFixed(1)} kn`);
export function fmtLatLon(lat: number, lon: number) {
  const f = (v: number, p: string, n: string) => {
    const a = Math.abs(v);
    const d = Math.floor(a);
    return `${d}°${((a - d) * 60).toFixed(3).padStart(6, "0")}′${v >= 0 ? p : n}`;
  };
  return `${f(lat, "N", "S")} ${f(lon, "E", "W")}`;
}
export function fmtTime(t: number | null | undefined, withDate = false) {
  if (t === null || t === undefined || !Number.isFinite(t)) return "—";
  const d = new Date(t);
  return withDate
    ? d.toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })
    : d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
}
export function fmtDuration(h: number | null | undefined) {
  if (h === null || h === undefined || !Number.isFinite(h)) return "—";
  const hh = Math.floor(h);
  const mm = Math.round((h - hh) * 60);
  return hh >= 24 ? `${Math.floor(hh / 24)} d ${hh % 24} h` : `${hh} h ${String(mm).padStart(2, "0")} min`;
}
