import WebSocket from "ws";
import { fromSourceUnit, type MetricDef, type PointStatus, type PointValue, type Sample, type SourceStatus } from "@james/marine";
import type { HomeAssistantBinding } from "@james/marine/schema";
import type { DataHub } from "../hub.js";
import { Backoff, describeError, redactUrl, silentLogger, type Logger } from "./common.js";

/** Only these message types may ever be sent to Home Assistant (read-only integration). */
export const HA_ALLOWED_MESSAGES = new Set(["auth", "subscribe_entities", "get_states", "ping"]);

export interface HomeAssistantOptions {
  url: string;
  token: string | null;
  bindings: Map<string, HomeAssistantBinding>;
  metrics: Map<string, MetricDef>;
  hub: DataHub;
  log?: Logger;
  clock?: () => number;
  livenessMs?: number;
  backoff?: Backoff;
}

interface EntityState {
  s: string;
  a: Record<string, unknown>;
  /** last_updated, epoch seconds */
  lu?: number;
  lc?: number;
}

export interface DiscoveredEntity {
  entityId: string;
  name: string | null;
  deviceClass: string | null;
  unit: string | null;
  state: string;
  lastUpdated: string | null;
}

/**
 * Read-only Home Assistant client over the WebSocket API.
 * Subscribes with `subscribe_entities` to the mapped entities only, so James
 * receives state changes for exactly the sensors it shows.
 */
export class HomeAssistantAdapter {
  readonly id = "homeassistant" as const;
  private ws: WebSocket | null = null;
  private timer: NodeJS.Timeout | null = null;
  private pingTimer: NodeJS.Timeout | null = null;
  private stopped = true;
  private nextId = 1;
  private subId = 0;
  private entities = new Map<string, EntityState>();
  private pending = new Map<number, (msg: { success?: boolean; result?: unknown; error?: { message?: string } }) => void>();
  private byEntity = new Map<string, { id: string; binding: HomeAssistantBinding }[]>();
  private readonly log: Logger;
  private readonly backoff: Backoff;
  status: SourceStatus = { id: "homeassistant", label: "Home Assistant", state: "connecting", lastMessageAt: null, detail: null, version: null };
  readonly sent: { type: string }[] = [];

  constructor(private readonly o: HomeAssistantOptions) {
    this.log = o.log ?? silentLogger;
    this.backoff = o.backoff ?? new Backoff();
    for (const [id, b] of o.bindings) {
      const list = this.byEntity.get(b.entityId) ?? [];
      list.push({ id, binding: b });
      this.byEntity.set(b.entityId, list);
    }
  }

  private get now(): number {
    return (this.o.clock ?? Date.now)();
  }

  private setStatus(patch: Partial<SourceStatus>): void {
    this.status = { ...this.status, ...patch };
    this.o.hub.setSource(this.status);
  }

  start(): void {
    this.stopped = false;
    if (!this.o.token) {
      this.setStatus({ state: "not_configured", detail: "No Home Assistant access token configured (secrets file)." });
      return;
    }
    this.setStatus({ state: "connecting", detail: null });
    this.connect();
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
    this.timer = setTimeout(() => this.connect(), delay);
    this.timer.unref?.();
  }

  private send(msg: { type: string; [k: string]: unknown }): number {
    if (!HA_ALLOWED_MESSAGES.has(msg.type)) throw new Error(`Refusing to send "${msg.type}" to Home Assistant (read-only integration).`);
    const withId = msg.type === "auth" ? msg : { id: this.nextId++, ...msg };
    this.sent.push({ type: msg.type });
    this.ws?.send(JSON.stringify(withId));
    return (withId as { id?: number }).id ?? 0;
  }

  private connect(): void {
    if (this.stopped) return;
    const url = this.o.url.replace(/\/+$/, "").replace(/^http/, "ws") + "/api/websocket";
    const ws = new WebSocket(url, { handshakeTimeout: 8000, maxPayload: 8 * 1024 * 1024 });
    this.ws = ws;
    this.nextId = 1;
    let lastSeen = this.now;
    ws.on("message", (data) => {
      lastSeen = this.now;
      this.status.lastMessageAt = lastSeen;
      let msg: { type?: string; id?: number; ha_version?: string; event?: unknown; success?: boolean; result?: unknown; error?: { message?: string } };
      try {
        msg = JSON.parse(data.toString());
      } catch {
        return;
      }
      switch (msg.type) {
        case "auth_required":
          this.send({ type: "auth", access_token: this.o.token });
          break;
        case "auth_invalid":
          this.setStatus({ state: "auth_failed", detail: "Home Assistant rejected the access token." });
          this.log.warn({ source: "homeassistant" }, "Home Assistant authentication failed");
          ws.removeAllListeners("close");
          ws.close();
          this.schedule(this.backoff.max());
          break;
        case "auth_ok":
          this.backoff.reset();
          this.setStatus({ state: "connected", detail: null, version: msg.ha_version ?? null, lastMessageAt: this.now });
          this.log.info({ source: "homeassistant", url: redactUrl(url), entities: this.byEntity.size }, "Home Assistant connected");
          if (this.byEntity.size) this.subId = this.send({ type: "subscribe_entities", entity_ids: [...this.byEntity.keys()] });
          this.pingTimer = setInterval(() => {
            if (this.now - lastSeen > (this.o.livenessMs ?? 60_000)) {
              this.log.warn({ source: "homeassistant" }, "Home Assistant silent; reconnecting");
              ws.terminate();
              return;
            }
            if (ws.readyState === ws.OPEN) this.send({ type: "ping" });
          }, 20_000);
          this.pingTimer.unref?.();
          break;
        case "event":
          if (msg.id === this.subId) this.handleEntities(msg.event);
          break;
        case "result":
          if (msg.id !== undefined && this.pending.has(msg.id)) {
            this.pending.get(msg.id)!(msg);
            this.pending.delete(msg.id);
          }
          break;
      }
    });
    ws.on("error", (err) => {
      if (this.status.state !== "auth_failed") this.setStatus({ state: "disconnected", detail: `Home Assistant not reachable: ${describeError(err)}` });
    });
    ws.on("close", () => {
      if (this.pingTimer) clearInterval(this.pingTimer);
      this.pingTimer = null;
      this.ws = null;
      for (const cb of this.pending.values()) cb({ success: false, error: { message: "Connection closed" } });
      this.pending.clear();
      if (this.stopped) return;
      if (this.status.state === "connected" || this.status.state === "connecting") this.setStatus({ state: "disconnected", detail: "Home Assistant connection closed." });
      this.schedule(this.backoff.next());
    });
  }

  /** Apply a `subscribe_entities` event (compressed state format: a = added, c = changed, r = removed). */
  handleEntities(event: unknown): void {
    const ev = event as {
      a?: Record<string, EntityState>;
      c?: Record<string, { "+"?: Partial<EntityState>; "-"?: { a?: string[] } }>;
      r?: string[];
    };
    const changed = new Set<string>();
    for (const [id, st] of Object.entries(ev.a ?? {})) {
      this.entities.set(id, { s: st.s, a: st.a ?? {}, lu: st.lu ?? st.lc, lc: st.lc });
      changed.add(id);
    }
    for (const [id, diff] of Object.entries(ev.c ?? {})) {
      const cur = this.entities.get(id);
      if (!cur) continue;
      const plus = diff["+"] ?? {};
      if (plus.s !== undefined) cur.s = plus.s;
      if (plus.a) Object.assign(cur.a, plus.a);
      for (const k of diff["-"]?.a ?? []) delete cur.a[k];
      if (plus.lu !== undefined) cur.lu = plus.lu;
      if (plus.lc !== undefined) {
        cur.lc = plus.lc;
        if (plus.lu === undefined) cur.lu = plus.lc;
      }
      changed.add(id);
    }
    for (const id of ev.r ?? []) {
      this.entities.delete(id);
      for (const t of this.byEntity.get(id) ?? []) {
        this.o.hub.ingest("homeassistant", [{ id: t.id, value: null, status: "unavailable", ref: id, sourceTime: this.now }]);
      }
    }
    const samples: Sample[] = [];
    for (const id of changed) samples.push(...this.toSamples(id));
    if (samples.length) this.o.hub.ingest("homeassistant", samples);
  }

  private toSamples(entityId: string): Sample[] {
    const st = this.entities.get(entityId);
    const targets = this.byEntity.get(entityId);
    if (!st || !targets) return [];
    const sourceTime = st.lu !== undefined ? Math.round(st.lu * 1000) : null;
    return targets.map(({ id, binding }) => {
      const def = this.o.metrics.get(id);
      const { value, status } = def ? interpretHa(def, st, binding) : { value: null, status: "invalid" as PointStatus };
      return { id, value, status, ref: binding.attribute ? `${entityId}#${binding.attribute}` : entityId, provenance: "Home Assistant", sourceTime };
    });
  }

  /** On-demand entity discovery for the settings page (one get_states call). */
  async discover(): Promise<DiscoveredEntity[]> {
    if (!this.ws || this.status.state !== "connected") throw new Error("Home Assistant is not connected.");
    const id = this.send({ type: "get_states" });
    const res = await new Promise<{ success?: boolean; result?: unknown; error?: { message?: string } }>((resolve) => {
      this.pending.set(id, resolve);
      setTimeout(() => {
        if (this.pending.delete(id)) resolve({ success: false, error: { message: "Timed out" } });
      }, 10_000).unref?.();
    });
    if (!res.success || !Array.isArray(res.result)) throw new Error(res.error?.message ?? "Discovery failed");
    const interesting = /^(temperature|humidity|battery|voltage|current|power|energy|moisture|pressure|signal_strength|connectivity|plug|power_factor)$/;
    return (res.result as { entity_id: string; state: string; last_updated?: string; attributes?: Record<string, unknown> }[])
      .filter((e) => /^(sensor|binary_sensor)\./.test(e.entity_id))
      .filter((e) => interesting.test(String(e.attributes?.device_class ?? "")) || /climate|saloon|cabin|bilge|battery|shore|tank/.test(e.entity_id))
      .slice(0, 300)
      .map((e) => ({
        entityId: e.entity_id,
        name: typeof e.attributes?.friendly_name === "string" ? e.attributes.friendly_name : null,
        deviceClass: typeof e.attributes?.device_class === "string" ? e.attributes.device_class : null,
        unit: typeof e.attributes?.unit_of_measurement === "string" ? e.attributes.unit_of_measurement : null,
        state: String(e.state).slice(0, 40),
        lastUpdated: e.last_updated ?? null,
      }));
  }
}

/**
 * Interpret an HA state for a metric. The entity's own unit_of_measurement is
 * authoritative; values in an unexpected unit are marked invalid, not guessed.
 */
export function interpretHa(def: MetricDef, st: EntityState, binding: HomeAssistantBinding): { value: PointValue; status: PointStatus } {
  const raw = binding.attribute ? st.a[binding.attribute] : st.s;
  if (raw === undefined || raw === null || raw === "unavailable" || raw === "unknown" || raw === "") return { value: null, status: "unavailable" };
  if (def.quantity === "boolean") {
    if (raw === "on" || raw === true) return { value: true, status: "ok" };
    if (raw === "off" || raw === false) return { value: false, status: "ok" };
    return { value: null, status: "invalid" };
  }
  if (def.quantity === "text") return { value: String(raw).slice(0, 100), status: "ok" };
  const n = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(n)) return { value: null, status: "invalid" };
  const unit = binding.attribute ? (binding.unit ?? null) : typeof st.a.unit_of_measurement === "string" ? st.a.unit_of_measurement : null;
  const si = fromSourceUnit(def.quantity, n, unit);
  return si === undefined ? { value: null, status: "invalid" } : { value: si, status: "ok" };
}
