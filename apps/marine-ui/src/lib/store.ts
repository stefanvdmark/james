import {
  evaluateFreshness,
  fromWire,
  type Binding,
  type DataPoint,
  type DemoScenario,
  type Feed,
  type Freshness,
  type SourceId,
  type SourceStatus,
  type StreamMessage,
} from "@james/marine";
import type { NavStreamMessage, NotificationStreamMessage, NotificationSummary } from "@james/marine";
import { navStore } from "./navigation";

export type LinkState = "connecting" | "open" | "closed";

/**
 * The browser's single data layer. Exactly one WebSocket to the James server
 * carries every live value; components subscribe to individual metric ids and
 * never open upstream connections of their own. Switching between live and
 * demo replaces the whole dataset, so the two can never mix on screen.
 */
class DataStore {
  feed: Feed = "live";
  scenario: DemoScenario = "sailing";
  link: LinkState = "closed";
  /** serverTime − Date.now(), updated on every message. */
  offset = 0;
  lastMessageAt: number | null = null;
  linkDownSince: number | null = Date.now();
  points = new Map<string, DataPoint>();
  sources = new Map<SourceId, SourceStatus>();
  bindings: Record<string, Binding> = {};
  snapshotReceived = false;
  /** Notification Center summary (bell). Server-wide, the same for live and demo feeds. */
  notifications: NotificationSummary | null = null;
  private notificationListeners = new Set<() => void>();

  private ws: WebSocket | null = null;
  private retryTimer: number | null = null;
  private attempt = 0;
  private idListeners = new Map<string, Set<() => void>>();
  private globalListeners = new Set<() => void>();
  version = 0;

  now(): number {
    return Date.now() + this.offset;
  }

  connect(feed: Feed, scenario: DemoScenario): void {
    if (this.ws && this.feed === feed && this.scenario === scenario && this.link !== "closed") return;
    this.feed = feed;
    this.scenario = scenario;
    this.close();
    this.points = new Map();
    this.sources = new Map();
    this.bindings = {};
    this.snapshotReceived = false;
    this.open();
    this.emitAll();
  }

  private open(): void {
    const proto = location.protocol === "https:" ? "wss" : "ws";
    const qs = this.feed === "demo" ? `feed=demo&scenario=${encodeURIComponent(this.scenario)}` : "feed=live";
    const ws = new WebSocket(`${proto}://${location.host}/api/v1/stream?${qs}`);
    this.ws = ws;
    this.link = "connecting";
    ws.onopen = () => {
      this.link = "open";
      this.attempt = 0;
      this.linkDownSince = null;
      this.emitGlobal();
    };
    ws.onmessage = (ev) => {
      let msg: StreamMessage;
      try {
        msg = JSON.parse(String(ev.data)) as StreamMessage;
      } catch {
        return;
      }
      if ((msg as unknown as NavStreamMessage).type === "opencpn") return navStore.receive((msg as unknown as NavStreamMessage).state);
      if ((msg as unknown as NotificationStreamMessage).type === "notifications") return this.setNotifications((msg as unknown as NotificationStreamMessage).summary);
      this.handle(msg);
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.link = "closed";
      this.linkDownSince ??= Date.now();
      navStore.setLinkDown(true);
      this.emitAll();
      const delay = Math.min(15_000, 500 * 2 ** this.attempt++) * (0.6 + Math.random() * 0.4);
      this.retryTimer = window.setTimeout(() => this.open(), delay);
    };
  }

  /** Reconnect immediately (e.g. when the tab becomes visible again). */
  nudge(): void {
    if (this.link === "closed") {
      if (this.retryTimer) clearTimeout(this.retryTimer);
      this.open();
    }
  }

  close(): void {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      ws.onclose = null;
      ws.close();
    }
    this.link = "closed";
  }

  handle(msg: StreamMessage): void {
    if ("serverTime" in msg) this.offset = msg.serverTime - Date.now();
    this.lastMessageAt = Date.now();
    switch (msg.type) {
      case "snapshot": {
        this.bindings = msg.bindings;
        this.points = new Map(msg.points.map((w) => [w.id, fromWire(w)]));
        this.sources = new Map(msg.sources.map((s) => [s.id, s]));
        this.snapshotReceived = true;
        this.emitAll();
        break;
      }
      case "delta": {
        for (const w of msg.points) {
          this.points.set(w.id, fromWire(w));
          this.emitId(w.id);
        }
        if (msg.sources) {
          for (const s of msg.sources) this.sources.set(s.id, s);
          this.emitAll();
        } else this.emitGlobal();
        break;
      }
      default:
        break;
    }
  }

  setNotifications(summary: NotificationSummary): void {
    this.notifications = summary;
    for (const cb of this.notificationListeners) cb();
  }

  subscribeNotifications(cb: () => void): () => void {
    this.notificationListeners.add(cb);
    return () => this.notificationListeners.delete(cb);
  }

  /** Freshness of a metric as shown right now. */
  freshness(id: string, staleOverride?: number): Freshness & { binding: Binding | undefined; point: DataPoint | undefined } {
    const binding = this.bindings[id];
    const point = this.points.get(id);
    if (this.link !== "open" && this.snapshotReceived) {
      return {
        availability: point ? "stale" : "waiting",
        ageSec: point ? Math.max(0, (this.now() - point.basis) / 1000) : null,
        reason: "Connection to the James server lost.",
        binding,
        point,
      };
    }
    if (!this.snapshotReceived) return { availability: "waiting", ageSec: null, reason: "Connecting…", binding, point };
    const staleAfterSec = Math.min(binding?.staleAfterSec ?? Infinity, staleOverride ?? Infinity);
    const f = evaluateFreshness({
      point,
      configured: Boolean(binding),
      sourceState: binding ? this.sources.get(binding.source)?.state : undefined,
      staleAfterSec: Number.isFinite(staleAfterSec) ? staleAfterSec : 30,
      now: this.now(),
    });
    return { ...f, binding, point };
  }

  // --- subscriptions --------------------------------------------------

  subscribeId(id: string, cb: () => void): () => void {
    let set = this.idListeners.get(id);
    if (!set) this.idListeners.set(id, (set = new Set()));
    set.add(cb);
    return () => set!.delete(cb);
  }

  subscribeGlobal(cb: () => void): () => void {
    this.globalListeners.add(cb);
    return () => this.globalListeners.delete(cb);
  }

  private emitId(id: string): void {
    for (const cb of this.idListeners.get(id) ?? []) cb();
  }

  private emitGlobal(): void {
    this.version++;
    for (const cb of this.globalListeners) cb();
  }

  private emitAll(): void {
    this.version++;
    for (const set of this.idListeners.values()) for (const cb of set) cb();
    for (const cb of this.globalListeners) cb();
  }
}

export const store = new DataStore();

if (typeof document !== "undefined") {
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") store.nudge();
  });
}
