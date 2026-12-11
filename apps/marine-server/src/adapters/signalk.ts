import WebSocket from "ws";
import type { MetricDef, Sample, SourceStatus } from "@james/marine";
import type { SignalKBinding } from "@james/marine/schema";
import type { DataHub } from "../hub.js";
import { Backoff, describeError, redactUrl, silentLogger, type Logger } from "./common.js";
import { interpretSignalK, parseTime } from "./values.js";

export interface SignalKOptions {
  url: string;
  token?: string | null;
  bindings: Map<string, SignalKBinding>;
  metrics: Map<string, MetricDef>;
  hub: DataHub;
  log?: Logger;
  clock?: () => number;
  /** Liveness: reconnect when nothing (data or pong) arrives for this long. */
  livenessMs?: number;
  backoff?: Backoff;
}

/**
 * Read-only Signal K client.
 *
 * 1. REST: GET /signalk/v1/api/vessels/self for the initial state.
 * 2. WebSocket: /signalk/v1/stream?subscribe=none, then an explicit
 *    subscription for the mapped paths only.
 * The client never sends PUT requests or deltas.
 */
export class SignalKAdapter {
  readonly id = "signalk" as const;
  private ws: WebSocket | null = null;
  private timer: NodeJS.Timeout | null = null;
  private pingTimer: NodeJS.Timeout | null = null;
  private stopped = true;
  private selfContext: string | null = null;
  private byPath = new Map<string, { id: string; binding: SignalKBinding }[]>();
  private readonly log: Logger;
  private readonly backoff: Backoff;
  status: SourceStatus = { id: "signalk", label: "Signal K", state: "connecting", lastMessageAt: null, detail: null, version: null };
  /** Messages sent upstream (tests assert these are read-only). */
  readonly sent: unknown[] = [];

  constructor(private readonly o: SignalKOptions) {
    this.log = o.log ?? silentLogger;
    this.backoff = o.backoff ?? new Backoff();
    for (const [id, b] of o.bindings) {
      const list = this.byPath.get(b.path) ?? [];
      list.push({ id, binding: b });
      this.byPath.set(b.path, list);
    }
  }

  private get now(): number {
    return (this.o.clock ?? Date.now)();
  }

  private headers(): Record<string, string> {
    return this.o.token ? { Authorization: `Bearer ${this.o.token}` } : {};
  }

  private setStatus(patch: Partial<SourceStatus>): void {
    this.status = { ...this.status, ...patch };
    this.o.hub.setSource(this.status);
  }

  start(): void {
    this.stopped = false;
    this.setStatus({ state: "connecting", detail: null });
    void this.connect();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.ws?.removeAllListeners();
    this.ws?.on("error", () => {});
    this.ws?.terminate();
    this.ws = null;
  }

  private schedule(delay: number): void {
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.connect(), delay);
    this.timer.unref?.();
  }

  private async connect(): Promise<void> {
    if (this.stopped) return;
    const base = this.o.url.replace(/\/+$/, "");
    try {
      const res = await fetch(`${base}/signalk/v1/api/vessels/self`, { headers: this.headers(), signal: AbortSignal.timeout(8000) });
      if (res.status === 401 || res.status === 403) {
        this.setStatus({ state: "auth_failed", detail: "Signal K requires a token with read access (see DEPLOYMENT.md)." });
        this.log.warn({ source: "signalk", status: res.status }, "Signal K rejected the request (authentication)");
        return this.schedule(this.backoff.max());
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = (await res.json()) as Record<string, unknown>;
      this.ingestFull(body);
      void this.fetchVersion(base);
    } catch (err) {
      this.setStatus({ state: "disconnected", detail: `Signal K not reachable: ${describeError(err)}` });
      return this.schedule(this.backoff.next());
    }
    if (this.stopped) return;
    this.openStream(base);
  }

  private async fetchVersion(base: string): Promise<void> {
    try {
      const r = await fetch(`${base}/signalk`, { headers: this.headers(), signal: AbortSignal.timeout(4000) });
      const d = (await r.json()) as { server?: { version?: string } };
      if (d.server?.version) this.setStatus({ version: d.server.version });
    } catch {
      /* optional */
    }
  }

  private openStream(base: string): void {
    const url = base.replace(/^http/, "ws") + "/signalk/v1/stream?subscribe=none";
    const ws = new WebSocket(url, { headers: this.headers(), handshakeTimeout: 8000, maxPayload: 4 * 1024 * 1024 });
    this.ws = ws;
    let lastSeen = this.now;
    ws.on("unexpected-response", (_req, res) => {
      const code = res.statusCode ?? 0;
      if (code === 401 || code === 403) {
        this.setStatus({ state: "auth_failed", detail: "Signal K stream rejected the token." });
        ws.removeAllListeners("close");
        ws.on("error", () => {});
        ws.terminate();
        this.schedule(this.backoff.max());
      } else {
        ws.emit("error", new Error(`HTTP ${code}`));
      }
    });
    ws.on("open", () => {
      const subscribe = {
        context: "vessels.self",
        subscribe: [...this.byPath.keys()].map((path) => ({ path, policy: "instant", minPeriod: 200 })),
      };
      this.send(subscribe);
      this.backoff.reset();
      this.setStatus({ state: "connected", detail: null, lastMessageAt: this.now });
      this.log.info({ source: "signalk", url: redactUrl(url), paths: this.byPath.size }, "Signal K stream connected");
      const liveness = this.o.livenessMs ?? 45_000;
      this.pingTimer = setInterval(() => {
        if (this.now - lastSeen > liveness) {
          this.log.warn({ source: "signalk" }, "Signal K stream silent; reconnecting");
          ws.terminate();
          return;
        }
        if (ws.readyState === ws.OPEN) ws.ping();
      }, Math.min(15_000, liveness / 3));
      this.pingTimer.unref?.();
    });
    ws.on("pong", () => (lastSeen = this.now));
    ws.on("message", (data) => {
      lastSeen = this.now;
      this.status.lastMessageAt = lastSeen;
      try {
        this.handleMessage(JSON.parse(data.toString()));
      } catch {
        /* ignore malformed */
      }
    });
    ws.on("error", (err) => {
      if (this.status.state !== "auth_failed") this.setStatus({ state: "disconnected", detail: `Signal K stream error: ${describeError(err)}` });
    });
    ws.on("close", () => {
      if (this.pingTimer) clearInterval(this.pingTimer);
      this.pingTimer = null;
      this.ws = null;
      if (this.stopped) return;
      if (this.status.state === "connected") this.setStatus({ state: "disconnected", detail: "Signal K stream closed." });
      this.log.warn({ source: "signalk" }, "Signal K stream closed; reconnecting");
      this.schedule(this.backoff.next());
    });
  }

  private send(msg: unknown): void {
    this.sent.push(msg);
    this.ws?.send(JSON.stringify(msg));
  }

  handleMessage(msg: unknown): void {
    const m = msg as { self?: string; context?: string; updates?: unknown[] };
    if (typeof m.self === "string" && !m.updates) {
      this.selfContext = m.self.startsWith("vessels.") ? m.self : `vessels.${m.self}`;
      return;
    }
    if (!Array.isArray(m.updates)) return;
    if (m.context && m.context !== "vessels.self" && this.selfContext && m.context !== this.selfContext) return;
    const samples: Sample[] = [];
    for (const u of m.updates as { $source?: string; source?: { label?: string }; timestamp?: string; values?: { path?: string; value?: unknown }[] }[]) {
      if (!Array.isArray(u.values)) continue;
      const src = u.$source ?? u.source?.label;
      const ts = parseTime(u.timestamp);
      for (const v of u.values) {
        if (typeof v.path !== "string") continue;
        samples.push(...this.toSamples(v.path, v.value, ts, src));
      }
    }
    if (samples.length) this.o.hub.ingest("signalk", samples);
  }

  private toSamples(path: string, raw: unknown, ts: number | null, src: string | undefined): Sample[] {
    const targets = this.byPath.get(path);
    if (!targets) return [];
    const out: Sample[] = [];
    for (const { id, binding } of targets) {
      if (binding.source && src !== binding.source) continue;
      const def = this.o.metrics.get(id);
      if (!def) continue;
      const { value, status } = interpretSignalK(def.quantity, raw);
      out.push({ id, value, status, ref: path, provenance: src, sourceTime: ts });
    }
    return out;
  }

  /** Initial state from the REST full model (vessels/self). */
  ingestFull(body: Record<string, unknown>): void {
    const samples: Sample[] = [];
    for (const [path, targets] of this.byPath) {
      let node: unknown = body;
      for (const part of path.split(".")) node = node && typeof node === "object" ? (node as Record<string, unknown>)[part] : undefined;
      if (!node || typeof node !== "object" || !("value" in node)) continue;
      const leaf = node as { value: unknown; timestamp?: string; $source?: string; values?: Record<string, { value: unknown; timestamp?: string }> };
      for (const { id, binding } of targets) {
        const def = this.o.metrics.get(id);
        if (!def) continue;
        let entry: { value: unknown; timestamp?: string } | undefined = leaf;
        let src = leaf.$source;
        if (binding.source && leaf.$source !== binding.source) {
          entry = leaf.values?.[binding.source];
          src = binding.source;
        }
        if (!entry) continue;
        const { value, status } = interpretSignalK(def.quantity, entry.value);
        samples.push({ id, value, status, ref: path, provenance: src, sourceTime: parseTime(entry.timestamp) });
      }
    }
    if (samples.length) this.o.hub.ingest("signalk", samples);
  }
}
