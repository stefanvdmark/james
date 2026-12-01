import WebSocket from "ws";
import type { ConnectionHealth, MeasurementId } from "@james/shared";
import type { IngestUpdate, NotificationInput } from "../state/store.js";
import { Backoff } from "./backoff.js";
import { applyTransform, type Mapping, type Transform } from "./mapping.js";
import { redactUrl, silentLogger, type AdapterLogger, type SourceAdapter, type StateSink } from "./types.js";

export interface SignalKOptions {
  url: string;
  token: string | null;
  mapping: Mapping["signalk"];
  sink: StateSink;
  logger?: AdapterLogger;
  clock?: () => number;
  backoff?: Backoff;
  pingIntervalMs?: number;
  pongTimeoutMs?: number;
  fetchImpl?: typeof fetch;
}

const NOTIFICATION_STATES = new Set(["normal", "nominal", "alert", "warn", "alarm", "emergency"]);

/**
 * Read-only Signal K client.
 *
 * 1. Loads initial state over REST (GET /signalk/v1/api/vessels/self).
 * 2. Opens the delta stream with subscribe=none and subscribes only to mapped paths
 *    and notification paths.
 * 3. Tracks liveness with WebSocket ping/pong and reconnects with backoff.
 * It never sends PUT requests or any other write.
 */
export class SignalKAdapter implements SourceAdapter {
  readonly id = "signalk";
  private readonly opts: Required<Omit<SignalKOptions, "token" | "fetchImpl">> & { token: string | null; fetchImpl: typeof fetch };
  private readonly byPath = new Map<string, { id: MeasurementId; transform: Transform }>();
  private ws: WebSocket | null = null;
  private stopped = true;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private pingTimer: NodeJS.Timeout | null = null;
  private pongTimer: NodeJS.Timeout | null = null;
  private state: ConnectionHealth;

  constructor(opts: SignalKOptions) {
    this.opts = {
      logger: silentLogger,
      clock: Date.now,
      backoff: new Backoff(1000, 60_000),
      pingIntervalMs: 15_000,
      pongTimeoutMs: 10_000,
      fetchImpl: fetch,
      ...opts,
    };
    for (const [id, m] of Object.entries(opts.mapping.measurements) as [string, { path: string; entityId: string; attribute?: string; transform: Transform }][]) {
      this.byPath.set(m.path, { id: id as MeasurementId, transform: m.transform });
    }
    this.state = {
      id: this.id,
      label: "Signal K",
      kind: "signalk",
      status: "disabled",
      lastMessageAt: null,
      lastError: null,
      reconnectAttempts: 0,
      nextRetryAt: null,
      technical: { url: redactUrl(opts.url), auth: opts.token ? "token" : "none", paths: String(this.byPath.size) },
    };
  }

  health(): ConnectionHealth {
    return { ...this.state };
  }

  private update(patch: Partial<ConnectionHealth>): void {
    this.state = { ...this.state, ...patch };
    this.opts.sink.setConnection(this.health());
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.update({ status: "connecting" });
    void this.connect();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.clearTimers();
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    const ws = this.ws;
    this.ws = null;
    if (ws && ws.readyState !== WebSocket.CLOSED) {
      await new Promise<void>((resolve) => {
        ws.once("close", () => resolve());
        ws.close();
        setTimeout(() => {
          ws.terminate();
          resolve();
        }, 1000).unref();
      });
    }
    this.update({ status: "disabled", nextRetryAt: null });
  }

  private headers(): Record<string, string> {
    return this.opts.token ? { Authorization: `Bearer ${this.opts.token}` } : {};
  }

  private async connect(): Promise<void> {
    if (this.stopped) return;
    const base = this.opts.url.replace(/\/+$/, "");
    try {
      const res = await this.opts.fetchImpl(`${base}/signalk/v1/api/vessels/self`, {
        headers: { ...this.headers(), Accept: "application/json" },
        signal: AbortSignal.timeout(10_000),
      });
      if (res.status === 401 || res.status === 403) {
        this.fail(`authentication failed (HTTP ${res.status})`, true);
        return;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status} loading initial state`);
      const body = (await res.json()) as unknown;
      if (this.stopped) return;
      this.loadInitial(body);
    } catch (err) {
      this.fail(err instanceof Error ? err.message : String(err), false);
      return;
    }

    const wsUrl = `${base.replace(/^http/, "ws")}/signalk/v1/stream?subscribe=none`;
    const ws = new WebSocket(wsUrl, { headers: this.headers(), handshakeTimeout: 10_000 });
    this.ws = ws;
    ws.on("open", () => {
      const paths = [...this.byPath.keys()];
      ws.send(
        JSON.stringify({
          context: "vessels.self",
          subscribe: [
            ...paths.map((path) => ({ path, period: 1000, policy: "instant" })),
            ...this.opts.mapping.notifications.map((path) => ({ path, policy: "instant" })),
          ],
        }),
      );
      this.opts.backoff.reset();
      this.update({ status: "connected", lastError: null, reconnectAttempts: 0, nextRetryAt: null, lastMessageAt: this.iso() });
      this.startPing(ws);
      this.opts.logger.info({ url: redactUrl(wsUrl) }, "Signal K stream connected");
    });
    ws.on("message", (data) => {
      this.state.lastMessageAt = this.iso();
      let msg: unknown;
      try {
        msg = JSON.parse(data.toString());
      } catch {
        return;
      }
      this.handleDelta(msg);
    });
    ws.on("pong", () => {
      if (this.pongTimer) clearTimeout(this.pongTimer);
      this.pongTimer = null;
      this.state.lastMessageAt = this.iso();
    });
    ws.on("unexpected-response", (_req, res) => {
      const auth = res.statusCode === 401 || res.statusCode === 403;
      this.fail(auth ? `authentication failed (HTTP ${res.statusCode})` : `stream rejected (HTTP ${res.statusCode})`, auth);
      ws.terminate();
    });
    ws.on("error", (err) => {
      this.opts.logger.warn({ err: err.message }, "Signal K stream error");
      this.state.lastError = err.message;
    });
    ws.on("close", () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.clearTimers();
      if (!this.stopped && this.state.status !== "error") this.fail(this.state.lastError ?? "stream closed", false);
    });
  }

  private iso(): string {
    return new Date(this.opts.clock()).toISOString();
  }

  private startPing(ws: WebSocket): void {
    this.clearTimers();
    this.pingTimer = setInterval(() => {
      if (ws.readyState !== WebSocket.OPEN) return;
      ws.ping();
      if (!this.pongTimer) {
        this.pongTimer = setTimeout(() => {
          this.opts.logger.warn({}, "Signal K did not answer ping; reconnecting");
          this.state.lastError = "no response to ping";
          ws.terminate();
        }, this.opts.pongTimeoutMs);
      }
    }, this.opts.pingIntervalMs);
  }

  private clearTimers(): void {
    if (this.pingTimer) clearInterval(this.pingTimer);
    if (this.pongTimer) clearTimeout(this.pongTimer);
    this.pingTimer = null;
    this.pongTimer = null;
  }

  private fail(message: string, auth: boolean): void {
    if (this.stopped) return;
    const delay = auth ? this.opts.backoff.max() : this.opts.backoff.next();
    this.update({
      status: auth ? "error" : "disconnected",
      lastError: message.slice(0, 300),
      reconnectAttempts: this.opts.backoff.attempt,
      nextRetryAt: new Date(this.opts.clock() + delay).toISOString(),
    });
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.stopped) {
        this.update({ status: "connecting" });
        void this.connect();
      }
    }, delay);
    this.reconnectTimer.unref();
  }

  /** Walk the full-model JSON for mapped paths. */
  loadInitial(body: unknown): void {
    const updates: IngestUpdate[] = [];
    for (const [path, m] of this.byPath) {
      const node = getPath(body, path);
      if (!isObj(node) || !("value" in node)) continue;
      const u = this.toUpdate(m.id, m.transform, path, node.value, node.timestamp, node.$source);
      if (u) updates.push(u);
    }
    if (updates.length) this.opts.sink.ingestBatch(updates);
    for (const path of this.opts.mapping.notifications) {
      const node = getPath(body, path);
      if (isObj(node) && "value" in node) this.handleNotification(path, node.value, node.timestamp, node.$source);
    }
  }

  handleDelta(msg: unknown): void {
    if (!isObj(msg) || !Array.isArray(msg.updates)) return;
    if (typeof msg.context === "string" && msg.context !== "vessels.self" && !msg.context.startsWith("vessels.urn")) return;
    const updates: IngestUpdate[] = [];
    for (const upd of msg.updates) {
      if (!isObj(upd) || !Array.isArray(upd.values)) continue;
      const src = typeof upd.$source === "string" ? upd.$source : undefined;
      for (const v of upd.values) {
        if (!isObj(v) || typeof v.path !== "string") continue;
        if (v.path.startsWith("notifications.")) {
          if (this.opts.mapping.notifications.some((p) => v.path === p || (v.path as string).startsWith(`${p}.`))) {
            this.handleNotification(v.path, v.value, upd.timestamp, src);
          }
          continue;
        }
        const m = this.byPath.get(v.path);
        if (!m) continue;
        const u = this.toUpdate(m.id, m.transform, v.path, v.value, upd.timestamp, src);
        if (u) updates.push(u);
      }
    }
    if (updates.length) this.opts.sink.ingestBatch(updates);
  }

  private toUpdate(
    id: MeasurementId,
    transform: Transform,
    path: string,
    raw: unknown,
    timestamp: unknown,
    source: unknown,
  ): IngestUpdate | null {
    const observedAt = typeof timestamp === "string" && !Number.isNaN(Date.parse(timestamp)) ? Date.parse(timestamp) : null;
    const value = raw === null ? undefined : applyTransform(transform, raw);
    return {
      id,
      value: value === undefined ? null : value,
      unavailable: value === undefined,
      observedAt,
      source: { adapter: this.id, ref: path, ...(typeof source === "string" ? { label: source.slice(0, 200) } : {}) },
    };
  }

  private handleNotification(path: string, value: unknown, timestamp: unknown, source: unknown): void {
    const observedAt = typeof timestamp === "string" && !Number.isNaN(Date.parse(timestamp)) ? Date.parse(timestamp) : null;
    const base = { path, observedAt, source: { adapter: this.id, ref: path, ...(typeof source === "string" ? { label: source } : {}) } };
    if (value === null) {
      this.opts.sink.notify({ ...base, state: "normal", message: "" } satisfies NotificationInput);
      return;
    }
    if (!isObj(value) || typeof value.state !== "string" || !NOTIFICATION_STATES.has(value.state)) return;
    this.opts.sink.notify({
      ...base,
      state: value.state as NotificationInput["state"],
      message: typeof value.message === "string" ? value.message.slice(0, 500) : "",
    });
  }
}

function isObj(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

function getPath(body: unknown, path: string): unknown {
  let cur: unknown = body;
  for (const seg of path.split(".")) {
    if (!isObj(cur)) return undefined;
    cur = cur[seg];
  }
  return cur;
}
