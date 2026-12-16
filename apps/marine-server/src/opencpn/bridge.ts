/**
 * HTTP client for the james_bridge_pi OpenCPN plugin (loopback only, bearer
 * token). The browser never talks to the bridge; only the James server does.
 */
import http from "node:http";

export type BridgeErrorKind = "unreachable" | "auth" | "http" | "timeout" | "protocol";

export class BridgeError extends Error {
  constructor(
    readonly kind: BridgeErrorKind,
    message: string,
    readonly status: number | null = null,
    readonly code: string | null = null,
  ) {
    super(message);
  }
}

// --- wire types (as emitted by james_bridge_pi 0.1.x) ----------------------

export interface BridgeWindow {
  name: string;
  exists: boolean;
  shown: boolean;
  active: boolean;
}
export interface BridgeStatus {
  bridge: { name: string; version: string; api: string; port?: number };
  /** Bridge ≥ 0.2 (OpenCPN ≥ 5.14); absent on older bridges. */
  features?: { routeCreation: boolean; navigation: boolean; navigationCommandsEnabled: boolean; follow: boolean };
  /** True once OpenCPN has a route under construction (after the first point). */
  routeBeingCreated?: boolean;
  follow?: boolean;
  instance: string;
  startedAt: number;
  now: number;
  opencpn: {
    version?: string;
    mainWindowTitle?: string;
    shuttingDown: boolean;
    canvasCount: number;
    appActive: boolean;
    canvasHasFocus: boolean;
    focusWindow: string | null;
    modalDialog: string | null;
    windows: BridgeWindow[];
  };
}
export interface BridgePoint {
  guid: string;
  name: string;
  lat: number;
  lon: number;
  active: boolean;
  time: number | null;
}
export interface BridgeRoute {
  guid: string;
  name: string;
  start: string;
  end: string;
  description: string;
  active: boolean;
  visible: boolean;
  pointCount: number;
  points?: BridgePoint[];
}
export interface BridgeRoutes {
  instance: string;
  activeRouteGuid: string | null;
  activeWaypointGuid: string | null;
  routes: BridgeRoute[];
}
export interface BridgeNavigation {
  instance: string;
  activeRouteGuid: string | null;
  activeWaypointGuid: string | null;
  routeCount: number;
  /** Bridge ≥ 0.2 only. */
  follow?: boolean;
  routeBeingCreated?: boolean;
  fix: null | { lat: number; lon: number; cog: number | null; sog: number | null; var: number | null; hdt: number | null; fixTime: number | null; nSats: number | null; receivedAt: number };
  leg: null | { xte: number | null; btw: number | null; dtw: number | null; waypointName: string; arrival: boolean; receivedAt: number };
  viewport: null | { clat: number; clon: number; ppm: number; rotation: number; chartScale: number; width: number; height: number; receivedAt: number };
  eventSeq: number;
}
export interface BridgeEvent {
  seq: number;
  at: number;
  id: string;
  body: string;
}
export interface BridgeFile {
  name: string;
  size: number;
  mtime: number;
}

export interface BridgeClientOptions {
  url: string;
  token: string;
  timeoutMs?: number;
}

export class BridgeClient {
  private readonly host: string;
  private readonly port: number;
  private readonly agent = new http.Agent({ keepAlive: false, maxSockets: 6 });

  constructor(private readonly o: BridgeClientOptions) {
    const u = new URL(o.url);
    if (u.protocol !== "http:" || !/^(127\.0\.0\.1|localhost|\[::1\])$/.test(u.hostname)) throw new Error("The OpenCPN bridge must be a loopback http:// URL");
    this.host = u.hostname.replace(/^\[|\]$/g, "");
    this.port = Number(u.port || 80);
  }

  /** Low-level request; resolves with status, headers and the raw body. */
  request(method: "GET" | "POST", path: string, opts: { body?: string; timeoutMs?: number; maxBytes?: number } = {}): Promise<{ status: number; body: Buffer }> {
    const timeoutMs = opts.timeoutMs ?? this.o.timeoutMs ?? 4000;
    const maxBytes = opts.maxBytes ?? 8 * 1024 * 1024;
    return new Promise((resolve, reject) => {
      const headers: Record<string, string> = { Authorization: `Bearer ${this.o.token}`, Accept: "application/json" };
      if (opts.body !== undefined) {
        headers["Content-Type"] = "application/x-www-form-urlencoded";
        headers["Content-Length"] = String(Buffer.byteLength(opts.body));
      }
      const req = http.request({ host: this.host, port: this.port, method, path, headers, agent: this.agent }, (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (c: Buffer) => {
          size += c.length;
          if (size > maxBytes) {
            req.destroy(new BridgeError("protocol", "Response too large"));
            return;
          }
          chunks.push(c);
        });
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks) }));
        res.on("error", (e) => reject(e instanceof BridgeError ? e : new BridgeError("unreachable", e.message)));
      });
      req.setTimeout(timeoutMs, () => req.destroy(new BridgeError("timeout", `No answer from the OpenCPN bridge within ${Math.round(timeoutMs / 1000)} s`)));
      req.on("error", (e: NodeJS.ErrnoException) => {
        if (e instanceof BridgeError) return reject(e);
        reject(new BridgeError("unreachable", e.code === "ECONNREFUSED" ? "OpenCPN bridge is not listening (OpenCPN not running, or the plugin is not enabled)" : e.message));
      });
      if (opts.body !== undefined) req.write(opts.body);
      req.end();
    });
  }

  async json<T>(method: "GET" | "POST", path: string, opts: { body?: string; timeoutMs?: number } = {}): Promise<T> {
    const r = await this.request(method, path, opts);
    let parsed: unknown;
    try {
      parsed = JSON.parse(r.body.toString("utf8"));
    } catch {
      throw new BridgeError("protocol", `Invalid JSON from bridge (HTTP ${r.status})`, r.status);
    }
    if (r.status === 401) throw new BridgeError("auth", "The OpenCPN bridge rejected the token", 401, "unauthorized");
    if (r.status >= 400) {
      const e = parsed as { error?: string; message?: string };
      throw new BridgeError("http", e.message ?? `HTTP ${r.status}`, r.status, e.error ?? null);
    }
    return parsed as T;
  }

  status() {
    return this.json<BridgeStatus>("GET", "/v1/status");
  }
  navigation() {
    return this.json<BridgeNavigation>("GET", "/v1/navigation");
  }
  routes(points: boolean) {
    return this.json<BridgeRoutes>("GET", `/v1/routes?points=${points ? 1 : 0}`);
  }
  events(after: number, waitSec: number) {
    return this.json<{ instance: string; latest: number; oldest: number; events: BridgeEvent[] }>("GET", `/v1/events?after=${after}&wait=${waitSec}`, { timeoutMs: (waitSec + 5) * 1000 });
  }
  files(kind: string) {
    return this.json<{ kind: string; dir: string; files: BridgeFile[] }>("GET", `/v1/files?kind=${encodeURIComponent(kind)}`);
  }
  async file(kind: string, name: string, maxBytes: number): Promise<Buffer> {
    const r = await this.request("GET", `/v1/file?kind=${encodeURIComponent(kind)}&name=${encodeURIComponent(name)}`, { timeoutMs: 20_000, maxBytes });
    if (r.status === 401) throw new BridgeError("auth", "The OpenCPN bridge rejected the token", 401);
    if (r.status !== 200) throw new BridgeError("http", `Could not read ${name} (HTTP ${r.status})`, r.status);
    return r.body;
  }
  log(lines: number) {
    return this.json<{ lines: string[] }>("GET", `/v1/log?lines=${lines}`);
  }
  post<T>(path: string, form: Record<string, string | number | string[]> = {}) {
    return this.json<T>("POST", path, { body: encodeForm(form) });
  }

  close() {
    this.agent.destroy();
  }
}

export function encodeForm(form: Record<string, string | number | string[]>): string {
  const parts: string[] = [];
  for (const [k, v] of Object.entries(form)) {
    for (const item of Array.isArray(v) ? v : [v]) parts.push(`${encodeURIComponent(k)}=${encodeURIComponent(String(item))}`);
  }
  return parts.join("&");
}
