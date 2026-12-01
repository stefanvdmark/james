import WebSocket from "ws";
import type { ConnectionHealth, MeasurementId } from "@james/shared";
import type { IngestUpdate } from "../state/store.js";
import { Backoff } from "./backoff.js";
import { applyTransform, type Mapping, type Transform } from "./mapping.js";
import { redactUrl, silentLogger, type AdapterLogger, type SourceAdapter, type StateSink } from "./types.js";

export interface HomeAssistantOptions {
  url: string;
  token: string;
  mapping: Mapping["homeassistant"];
  sink: StateSink;
  logger?: AdapterLogger;
  clock?: () => number;
  backoff?: Backoff;
  pingIntervalMs?: number;
  pongTimeoutMs?: number;
}

type HaState = {
  entity_id: string;
  state: string;
  attributes?: Record<string, unknown>;
  last_updated?: string;
  last_reported?: string;
};

type Entry = { id: MeasurementId; attribute?: string; transform: Transform };

/**
 * Read-only Home Assistant WebSocket client: authenticates with a long-lived access
 * token, loads initial entity states (get_states) and subscribes to state_changed.
 * It only ever sends auth, get_states, subscribe_events and ping messages.
 */
export class HomeAssistantAdapter implements SourceAdapter {
  readonly id = "homeassistant";
  private readonly opts: Required<HomeAssistantOptions>;
  private readonly byEntity = new Map<string, Entry[]>();
  private ws: WebSocket | null = null;
  private stopped = true;
  private msgId = 0;
  private getStatesId = -1;
  private subscribeId = -1;
  private pendingPing: number | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private pingTimer: NodeJS.Timeout | null = null;
  private pongTimer: NodeJS.Timeout | null = null;
  private state: ConnectionHealth;
  private authFailed = false;

  constructor(opts: HomeAssistantOptions) {
    this.opts = {
      logger: silentLogger,
      clock: Date.now,
      backoff: new Backoff(1000, 60_000),
      pingIntervalMs: 20_000,
      pongTimeoutMs: 10_000,
      ...opts,
    };
    for (const [id, m] of Object.entries(opts.mapping.measurements) as [string, { path: string; entityId: string; attribute?: string; transform: Transform }][]) {
      const list = this.byEntity.get(m.entityId) ?? [];
      list.push({ id: id as MeasurementId, attribute: m.attribute, transform: m.transform });
      this.byEntity.set(m.entityId, list);
    }
    this.state = {
      id: this.id,
      label: "Home Assistant",
      kind: "homeassistant",
      status: "disabled",
      lastMessageAt: null,
      lastError: null,
      reconnectAttempts: 0,
      nextRetryAt: null,
      technical: {
        url: redactUrl(opts.url),
        entities: [...this.byEntity.keys()].join(", ") || "(none)",
        ignoredMirrors: opts.mapping.mirrors.join(", ") || "(none)",
      },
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
    this.connect();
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

  private iso(): string {
    return new Date(this.opts.clock()).toISOString();
  }

  private send(ws: WebSocket, msg: Record<string, unknown>): number {
    const id = ++this.msgId;
    ws.send(JSON.stringify({ id, ...msg }));
    return id;
  }

  private connect(): void {
    if (this.stopped) return;
    this.authFailed = false;
    this.msgId = 0;
    const wsUrl = `${this.opts.url.replace(/\/+$/, "").replace(/^http/, "ws")}/api/websocket`;
    const ws = new WebSocket(wsUrl, { handshakeTimeout: 10_000 });
    this.ws = ws;
    ws.on("message", (data) => {
      this.state.lastMessageAt = this.iso();
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(data.toString()) as Record<string, unknown>;
      } catch {
        return;
      }
      this.handle(ws, msg);
    });
    ws.on("error", (err) => {
      this.state.lastError = err.message;
      this.opts.logger.warn({ err: err.message }, "Home Assistant connection error");
    });
    ws.on("close", () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.clearTimers();
      if (!this.stopped) this.fail(this.authFailed ? "authentication failed" : (this.state.lastError ?? "connection closed"), this.authFailed);
    });
  }

  private handle(ws: WebSocket, msg: Record<string, unknown>): void {
    switch (msg.type) {
      case "auth_required":
        ws.send(JSON.stringify({ type: "auth", access_token: this.opts.token }));
        return;
      case "auth_invalid":
        this.authFailed = true;
        this.state.lastError = "authentication failed";
        ws.close();
        return;
      case "auth_ok":
        this.getStatesId = this.send(ws, { type: "get_states" });
        this.subscribeId = this.send(ws, { type: "subscribe_events", event_type: "state_changed" });
        return;
      case "result":
        if (msg.id === this.getStatesId) {
          if (msg.success !== true || !Array.isArray(msg.result)) {
            this.state.lastError = "get_states failed";
            ws.close();
            return;
          }
          this.loadStates(msg.result as HaState[]);
          this.opts.backoff.reset();
          this.update({ status: "connected", lastError: null, reconnectAttempts: 0, nextRetryAt: null, lastMessageAt: this.iso() });
          this.startPing(ws);
          this.opts.logger.info({ url: redactUrl(this.opts.url) }, "Home Assistant connected");
        } else if (msg.id === this.subscribeId && msg.success !== true) {
          this.state.lastError = "subscription failed";
          ws.close();
        }
        return;
      case "event": {
        if (msg.id !== this.subscribeId) return;
        const event = msg.event as { data?: { entity_id?: string; new_state?: HaState | null } } | undefined;
        const entityId = event?.data?.entity_id;
        if (!entityId || !this.byEntity.has(entityId)) return;
        const ns = event?.data?.new_state;
        if (ns === null) {
          this.ingestState({ entity_id: entityId, state: "unavailable" }, this.opts.clock());
        } else if (ns) {
          this.ingestState(ns, null);
        }
        return;
      }
      case "pong":
        if (msg.id === this.pendingPing) {
          this.pendingPing = null;
          if (this.pongTimer) clearTimeout(this.pongTimer);
          this.pongTimer = null;
        }
        return;
    }
  }

  loadStates(states: HaState[]): void {
    const seen = new Set<string>();
    for (const s of states) {
      if (!this.byEntity.has(s.entity_id)) continue;
      seen.add(s.entity_id);
      this.ingestState(s, null);
    }
    for (const entityId of this.byEntity.keys()) {
      if (!seen.has(entityId)) this.opts.logger.warn({ entityId }, "Mapped Home Assistant entity not found");
    }
  }

  private ingestState(s: HaState, fallbackObserved: number | null): void {
    const entries = this.byEntity.get(s.entity_id);
    if (!entries) return;
    const ts = s.last_reported ?? s.last_updated;
    const observedAt = ts && !Number.isNaN(Date.parse(ts)) ? Date.parse(ts) : fallbackObserved;
    const updates: IngestUpdate[] = entries.map((e) => {
      const unavailableState = s.state === "unavailable" || s.state === "unknown";
      const raw = e.attribute ? s.attributes?.[e.attribute] : s.state;
      const value = unavailableState && !e.attribute ? undefined : applyTransform(e.transform, raw);
      return {
        id: e.id,
        value: value === undefined ? null : value,
        unavailable: value === undefined,
        observedAt,
        source: { adapter: this.id, ref: s.entity_id + (e.attribute ? `#${e.attribute}` : "") },
      };
    });
    this.opts.sink.ingestBatch(updates);
  }

  private startPing(ws: WebSocket): void {
    this.clearTimers();
    this.pingTimer = setInterval(() => {
      if (ws.readyState !== WebSocket.OPEN || this.pendingPing !== null) return;
      this.pendingPing = this.send(ws, { type: "ping" });
      this.pongTimer = setTimeout(() => {
        this.state.lastError = "no response to ping";
        this.opts.logger.warn({}, "Home Assistant did not answer ping; reconnecting");
        ws.terminate();
      }, this.opts.pongTimeoutMs);
    }, this.opts.pingIntervalMs);
  }

  private clearTimers(): void {
    if (this.pingTimer) clearInterval(this.pingTimer);
    if (this.pongTimer) clearTimeout(this.pongTimer);
    this.pingTimer = null;
    this.pongTimer = null;
    this.pendingPing = null;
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
        this.connect();
      }
    }, delay);
    this.reconnectTimer.unref();
  }
}
