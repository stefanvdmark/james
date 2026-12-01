import { randomUUID } from "node:crypto";
import {
  MEASUREMENTS,
  MEASUREMENT_IDS,
  formatValue,
  type ConnectionHealth,
  type Measurement,
  type MeasurementId,
  type Quality,
  type QualityReason,
  type Severity,
  type SourceRef,
  type VesselEvent,
  type VesselProfile,
  type EventKind,
} from "@james/shared";
import { HistoryBuffer } from "./history.js";

export interface MeasurementConfig {
  /** Adapter id that is authoritative for this measurement. Updates from any other adapter are ignored. */
  adapter: string;
  staleAfterSec: number;
}

export interface IngestUpdate {
  id: MeasurementId;
  value: number | boolean | null;
  /** True when the source explicitly reports that it has no valid value. */
  unavailable?: boolean;
  /** Source observation time in ms since epoch, when provided by the source. */
  observedAt: number | null;
  source: SourceRef;
}

export type IngestOutcome = "accepted" | "replay" | "not_authoritative" | "not_configured";

export interface NotificationInput {
  /** Signal K notification path, e.g. notifications.navigation.anchor */
  path: string;
  state: "normal" | "nominal" | "alert" | "warn" | "alarm" | "emergency";
  message: string;
  observedAt: number | null;
  source: SourceRef;
  /** Simulated notifications (demo) are labelled as such. */
  simulated?: boolean;
}

interface Rec {
  value: number | boolean | null;
  unavailable: boolean;
  observedAt: number | null;
  receivedAt: number;
  /** Effective freshness time: min(receivedAt, plausible observedAt). */
  freshAt: number;
  source: SourceRef;
}

export interface StoreOptions {
  profile: VesselProfile;
  simulated: boolean;
  clock: () => number;
  measurements: Partial<Record<MeasurementId, MeasurementConfig>>;
  eventLimit: number;
  history: { sampleSec: number; retentionMin: number };
  /** Observation times further in the future than this are treated as clock skew. */
  clockSkewToleranceMs?: number;
  idGen?: () => string;
  onEvent?: (e: VesselEvent) => void;
  /** Rule thresholds */
  thresholds?: Partial<RuleThresholds>;
}

export interface RuleThresholds {
  batteryLowSoc: number;
  batteryRecoverSoc: number;
  waterLowRatio: number;
  fridgeWarmK: number;
  fridgeOkK: number;
}

const DEFAULT_THRESHOLDS: RuleThresholds = {
  batteryLowSoc: 0.3,
  batteryRecoverSoc: 0.35,
  waterLowRatio: 0.15,
  fridgeWarmK: 273.15 + 8,
  fridgeOkK: 273.15 + 6,
};

const NOTIFICATION_SEVERITY: Record<NotificationInput["state"], Severity> = {
  normal: "info",
  nominal: "info",
  alert: "notice",
  warn: "warning",
  alarm: "alarm",
  emergency: "alarm",
};

export const SHORE_RELATED: MeasurementId[] = [
  "energy.shore.connected",
  "energy.shore.power",
  "energy.charger.power",
  "energy.battery.house.current",
  "energy.battery.house.soc",
  "energy.dc.loads.power",
  "energy.solar.power",
];

/**
 * Normalised live state for one vessel context (one demo session, or the boat).
 * Pure in-memory and clock-injected so it can be driven deterministically in tests.
 */
export class VesselStateStore {
  readonly profile: VesselProfile;
  readonly simulated: boolean;
  readonly clock: () => number;
  readonly history: HistoryBuffer;
  private readonly cfg: Partial<Record<MeasurementId, MeasurementConfig>>;
  private readonly recs = new Map<MeasurementId, Rec>();
  private readonly events: VesselEvent[] = [];
  private readonly connections = new Map<string, ConnectionHealth>();
  private readonly lastQuality = new Map<MeasurementId, { q: Quality; r: QualityReason | null }>();
  private readonly notificationState = new Map<string, NotificationInput["state"]>();
  private readonly activeNotifications = new Map<string, { severity: Severity; message: string; eventId: string; simulated: boolean }>();
  private readonly ruleState: { shore: boolean | null; batteryLow: boolean | null; waterLow: boolean | null; fridgeWarm: boolean | null } = {
    shore: null,
    batteryLow: null,
    waterLow: null,
    fridgeWarm: null,
  };
  private readonly skewMs: number;
  private readonly idGen: () => string;
  private readonly onEvent?: (e: VesselEvent) => void;
  private readonly eventLimit: number;
  private readonly thresholds: RuleThresholds;
  private lastSampleAt = 0;
  private listeners = new Set<() => void>();
  /** Diagnostics: updates ignored because another adapter is authoritative (mirrored entities). */
  ignoredMirrorUpdates = 0;
  ignoredReplays = 0;

  constructor(opts: StoreOptions) {
    this.profile = opts.profile;
    this.simulated = opts.simulated;
    this.clock = opts.clock;
    this.cfg = opts.measurements;
    this.eventLimit = opts.eventLimit;
    this.skewMs = opts.clockSkewToleranceMs ?? 5000;
    this.idGen = opts.idGen ?? (() => `evt_${randomUUID().replace(/-/g, "").slice(0, 16)}`);
    this.onEvent = opts.onEvent;
    this.thresholds = { ...DEFAULT_THRESHOLDS, ...opts.thresholds };
    this.history = new HistoryBuffer(opts.history.sampleSec, opts.history.retentionMin);
  }

  // -------------------------------------------------------------------------
  // Ingest
  // -------------------------------------------------------------------------

  ingest(u: IngestUpdate): IngestOutcome {
    const before = this.valuesFor(SHORE_RELATED);
    const outcome = this.applyUpdate(u);
    if (outcome === "accepted") this.evaluate(before);
    return outcome;
  }

  /** Apply several updates that belong to the same observation, then evaluate rules once. */
  ingestBatch(updates: IngestUpdate[]): IngestOutcome[] {
    const before = this.valuesFor(SHORE_RELATED);
    const outcomes = updates.map((u) => this.applyUpdate(u));
    if (outcomes.includes("accepted")) this.evaluate(before);
    return outcomes;
  }

  private applyUpdate(u: IngestUpdate): IngestOutcome {
    const cfg = this.cfg[u.id];
    if (!cfg) return "not_configured";
    if (cfg.adapter !== u.source.adapter) {
      this.ignoredMirrorUpdates++;
      return "not_authoritative";
    }
    const now = this.clock();
    const prev = this.recs.get(u.id);
    // Never let a replayed or out-of-order observation (e.g. full state re-sent after a
    // reconnect) make an old value look fresh again. Same timestamp counts as a replay only
    // when nothing changed.
    if (prev && u.observedAt !== null && prev.observedAt !== null) {
      const sameReading = prev.unavailable === Boolean(u.unavailable) && prev.value === (u.unavailable ? null : u.value);
      if (u.observedAt < prev.observedAt || (u.observedAt === prev.observedAt && sameReading)) {
        this.ignoredReplays++;
        return "replay";
      }
    }
    const plausibleObserved = u.observedAt !== null && u.observedAt <= now + this.skewMs ? u.observedAt : null;
    const freshAt = plausibleObserved !== null ? Math.min(now, plausibleObserved) : now;
    this.recs.set(u.id, {
      value: u.unavailable ? null : u.value,
      unavailable: Boolean(u.unavailable),
      observedAt: u.observedAt,
      receivedAt: now,
      freshAt,
      source: u.source,
    });
    return "accepted";
  }

  notify(n: NotificationInput): VesselEvent | null {
    const prevState = this.notificationState.get(n.path);
    if (prevState === n.state) return null; // duplicate (e.g. replay after reconnect)
    this.notificationState.set(n.path, n.state);
    const severity = NOTIFICATION_SEVERITY[n.state];
    const isNormal = n.state === "normal" || n.state === "nominal";
    const label = notificationLabel(n.path);
    if (isNormal) {
      const wasActive = this.activeNotifications.delete(n.path);
      if (!wasActive) return null; // first sighting of a normal state is not an event
      return this.addEvent({
        kind: "notification",
        severity: "info",
        title: `${label} cleared`,
        detail: n.message || `${label} returned to normal.`,
        source: n.source,
        measurementIds: notificationMeasurements(n.path),
        simulatedOverride: n.simulated,
      });
    }
    const evt = this.addEvent({
      kind: "notification",
      severity,
      title: n.simulated
        ? `Simulated ${label.toLowerCase()}${severity === "alarm" ? " alarm" : " notification"}`
        : `${label}${severity === "alarm" ? " alarm" : ""}`,
      detail: n.message || `${label} reported state "${n.state}".`,
      source: n.source,
      measurementIds: notificationMeasurements(n.path),
      simulatedOverride: n.simulated,
    });
    this.activeNotifications.set(n.path, { severity, message: n.message, eventId: evt.id, simulated: Boolean(n.simulated) });
    return evt;
  }

  // -------------------------------------------------------------------------
  // Connections
  // -------------------------------------------------------------------------

  setConnection(h: ConnectionHealth): void {
    const prev = this.connections.get(h.id);
    this.connections.set(h.id, h);
    if (!prev) return;
    const wasUp = prev.status === "connected";
    const isUp = h.status === "connected";
    if (wasUp && !isUp && (h.status === "disconnected" || h.status === "error")) {
      this.addEvent({
        kind: "connection_lost",
        severity: "warning",
        title: `Lost connection to ${h.label}`,
        detail: `James is no longer receiving data from ${h.label}. Readings from this source are marked as not updating until it reconnects.${h.lastError ? ` Last error: ${h.lastError}` : ""}`,
        source: { adapter: h.id, ref: "connection" },
        measurementIds: this.measurementsFromAdapter(h.id),
      });
    } else if (!wasUp && isUp && prev.lastMessageAt !== null) {
      this.addEvent({
        kind: "connection_restored",
        severity: "info",
        title: `Reconnected to ${h.label}`,
        detail: `James is receiving data from ${h.label} again. Older cached readings stay marked until fresh observations arrive.`,
        source: { adapter: h.id, ref: "connection" },
        measurementIds: [],
      });
    }
    this.evaluate();
  }

  getConnections(): ConnectionHealth[] {
    return [...this.connections.values()];
  }

  // -------------------------------------------------------------------------
  // Quality and evaluation
  // -------------------------------------------------------------------------

  staleAfterSec(id: MeasurementId): number {
    return this.cfg[id]?.staleAfterSec ?? MEASUREMENTS[id].staleAfterSec;
  }

  isConfigured(id: MeasurementId): boolean {
    return this.cfg[id] !== undefined;
  }

  private adapterConnected(adapter: string): boolean {
    const c = this.connections.get(adapter);
    return c === undefined || c.status === "connected";
  }

  quality(id: MeasurementId, now = this.clock()): { q: Quality; r: QualityReason | null; ageSec: number | null } {
    const cfg = this.cfg[id];
    if (!cfg) return { q: "missing", r: "not_configured", ageSec: null };
    const rec = this.recs.get(id);
    if (!rec) return { q: "missing", r: this.adapterConnected(cfg.adapter) ? "never_received" : "source_disconnected", ageSec: null };
    const ageSec = Math.max(0, (now - rec.freshAt) / 1000);
    if (!this.adapterConnected(cfg.adapter)) return { q: "stale", r: "source_disconnected", ageSec };
    if (rec.unavailable) return { q: "unavailable", r: "source_reports_unavailable", ageSec };
    if (ageSec > cfg.staleAfterSec) return { q: "stale", r: "not_updated", ageSec };
    return { q: "ok", r: null, ageSec };
  }

  measurement(id: MeasurementId, now = this.clock()): Measurement {
    const rec = this.recs.get(id);
    const { q, r, ageSec } = this.quality(id, now);
    return {
      id,
      value: rec ? rec.value : null,
      unit: MEASUREMENTS[id].unit,
      source: rec?.source ?? null,
      observedAt: rec?.observedAt != null ? new Date(rec.observedAt).toISOString() : null,
      receivedAt: rec ? new Date(rec.receivedAt).toISOString() : null,
      quality: q,
      reason: r,
      ageSec: ageSec === null ? null : Math.round(ageSec),
      staleAfterSec: this.staleAfterSec(id),
    };
  }

  /** Current value only if fresh ("ok"); null otherwise. */
  okValue(id: MeasurementId): number | boolean | null {
    const { q } = this.quality(id);
    if (q !== "ok") return null;
    return this.recs.get(id)?.value ?? null;
  }

  okNumber(id: MeasurementId): number | null {
    const v = this.okValue(id);
    return typeof v === "number" ? v : null;
  }

  allMeasurements(): Record<MeasurementId, Measurement> {
    const now = this.clock();
    const out = {} as Record<MeasurementId, Measurement>;
    for (const id of MEASUREMENT_IDS) out[id] = this.measurement(id, now);
    return out;
  }

  private valuesFor(ids: MeasurementId[]): Map<MeasurementId, number | boolean | null> {
    const m = new Map<MeasurementId, number | boolean | null>();
    for (const id of ids) m.set(id, this.okValue(id));
    return m;
  }

  /** Periodic evaluation: freshness transitions, rules and history sampling. */
  tick(): void {
    this.evaluate();
    const now = this.clock();
    if (now - this.lastSampleAt >= this.history.sampleSec * 1000) {
      this.lastSampleAt = now;
      const sample: Partial<Record<MeasurementId, number | null>> = {};
      for (const id of MEASUREMENT_IDS) {
        if (!this.cfg[id]) continue;
        const v = this.okValue(id);
        sample[id] = typeof v === "boolean" ? (v ? 1 : 0) : v;
      }
      this.history.push(now, sample);
    }
  }

  private evaluate(before?: Map<MeasurementId, number | boolean | null>): void {
    const now = this.clock();
    // Freshness transitions
    for (const id of MEASUREMENT_IDS) {
      if (!this.cfg[id]) continue;
      const cur = this.quality(id, now);
      const prev = this.lastQuality.get(id);
      this.lastQuality.set(id, { q: cur.q, r: cur.r });
      if (!prev) continue;
      const def = MEASUREMENTS[id];
      if (prev.q === "ok" && cur.q === "stale" && cur.r === "not_updated" && def.alertOnStale) {
        this.addEvent({
          kind: "sensor_stale",
          severity: "warning",
          title: `${def.label} has stopped updating`,
          detail: `No new ${def.label.toLowerCase()} reading for more than ${this.staleAfterSec(id)} s. The last value is kept for reference but may no longer be true.`,
          source: this.recs.get(id)?.source ?? { adapter: this.cfg[id]!.adapter, ref: id },
          measurementIds: [id],
        });
      } else if (prev.q === "stale" && prev.r === "not_updated" && cur.q === "ok" && def.alertOnStale) {
        this.addEvent({
          kind: "sensor_recovered",
          severity: "info",
          title: `${def.label} is updating again`,
          detail: `A fresh ${def.label.toLowerCase()} reading arrived: ${formatValue(id, this.recs.get(id)?.value ?? null)}.`,
          source: this.recs.get(id)?.source ?? { adapter: this.cfg[id]!.adapter, ref: id },
          measurementIds: [id],
        });
      } else if (prev.q === "ok" && cur.q === "unavailable" && def.alertOnStale) {
        this.addEvent({
          kind: "sensor_unavailable",
          severity: "warning",
          title: `${def.label} unavailable`,
          detail: `The source reports that the ${def.label.toLowerCase()} sensor has no valid reading.`,
          source: this.recs.get(id)?.source ?? { adapter: this.cfg[id]!.adapter, ref: id },
          measurementIds: [id],
        });
      }
    }
    this.evaluateRules(before);
    this.emitChange();
  }

  private evaluateRules(before?: Map<MeasurementId, number | boolean | null>): void {
    const t = this.thresholds;
    // Shore power transitions
    const shore = this.okValue("energy.shore.connected");
    if (typeof shore === "boolean") {
      if (this.ruleState.shore !== null && this.ruleState.shore !== shore) {
        this.addEvent({
          kind: shore ? "shore_power_restored" : "shore_power_lost",
          severity: shore ? "info" : "warning",
          title: shore ? "Shore power connected" : "Shore power disconnected",
          detail: shore
            ? "Shore power is present at the inlet again. The charger can resume charging the house battery."
            : "Shore power is no longer present at the inlet. The charger has stopped and the house battery now supplies everything on board.",
          source: this.recs.get("energy.shore.connected")!.source,
          measurementIds: SHORE_RELATED,
          before,
        });
      }
      this.ruleState.shore = shore;
    }
    // Battery low (with hysteresis)
    const soc = this.okNumber("energy.battery.house.soc");
    if (soc !== null) {
      const low = this.ruleState.batteryLow ? soc < t.batteryRecoverSoc : soc < t.batteryLowSoc;
      if (this.ruleState.batteryLow !== null && low !== this.ruleState.batteryLow) {
        this.addEvent({
          kind: low ? "battery_low" : "battery_recovered",
          severity: low ? "warning" : "info",
          title: low ? "House battery is getting low" : "House battery recovered",
          detail: low
            ? `State of charge dropped below ${Math.round(t.batteryLowSoc * 100)}%.`
            : `State of charge is back above ${Math.round(t.batteryRecoverSoc * 100)}%.`,
          source: this.recs.get("energy.battery.house.soc")!.source,
          measurementIds: ["energy.battery.house.soc", "energy.battery.house.current"],
        });
      }
      this.ruleState.batteryLow = low;
    }
    // Fresh water low
    const water = this.okNumber("water.fresh.level");
    if (water !== null) {
      const low = this.ruleState.waterLow ? water < t.waterLowRatio + 0.05 : water < t.waterLowRatio;
      if (this.ruleState.waterLow !== null && low && !this.ruleState.waterLow) {
        this.addEvent({
          kind: "water_low",
          severity: "notice",
          title: "Fresh water is running low",
          detail: `The fresh water tank is below ${Math.round(t.waterLowRatio * 100)}%.`,
          source: this.recs.get("water.fresh.level")!.source,
          measurementIds: ["water.fresh.level"],
        });
      }
      this.ruleState.waterLow = low;
    }
    // Fridge warm (with hysteresis)
    const fridge = this.okNumber("environment.fridge.temperature");
    if (fridge !== null) {
      const warm = this.ruleState.fridgeWarm ? fridge > t.fridgeOkK : fridge > t.fridgeWarmK;
      if (this.ruleState.fridgeWarm !== null && warm !== this.ruleState.fridgeWarm) {
        this.addEvent({
          kind: warm ? "fridge_warm" : "fridge_ok",
          severity: warm ? "warning" : "info",
          title: warm ? "Fridge is warmer than expected" : "Fridge temperature back to normal",
          detail: warm ? "The fridge temperature is above 8 °C." : "The fridge temperature is back below 6 °C.",
          source: this.recs.get("environment.fridge.temperature")!.source,
          measurementIds: ["environment.fridge.temperature", "energy.dc.loads.power"],
        });
      }
      this.ruleState.fridgeWarm = warm;
    }
  }

  // -------------------------------------------------------------------------
  // Events
  // -------------------------------------------------------------------------

  addEvent(e: {
    kind: EventKind;
    severity: Severity;
    title: string;
    detail: string;
    source: SourceRef;
    measurementIds: MeasurementId[];
    before?: Map<MeasurementId, number | boolean | null>;
    simulatedOverride?: boolean;
  }): VesselEvent {
    const now = this.clock();
    const evt: VesselEvent = {
      id: this.idGen(),
      ts: new Date(now).toISOString(),
      kind: e.kind,
      severity: e.severity,
      title: e.title.slice(0, 160),
      detail: e.detail.slice(0, 600),
      source: e.source,
      measurementIds: e.measurementIds,
      readings: e.measurementIds.map((id) => {
        const m = this.measurement(id, now);
        const reading: VesselEvent["readings"][number] = { id, value: m.value, quality: m.quality };
        if (e.before?.has(id)) reading.before = e.before.get(id) ?? null;
        return reading;
      }),
      simulated: this.simulated || Boolean(e.simulatedOverride),
    };
    this.events.push(evt);
    if (this.events.length > this.eventLimit) this.events.splice(0, this.events.length - this.eventLimit);
    this.onEvent?.(evt);
    return evt;
  }

  /** Load previously persisted events (onboard restart). */
  restoreEvents(events: VesselEvent[]): void {
    this.events.push(...events.slice(-this.eventLimit));
  }

  recentEvents(limit = 50): VesselEvent[] {
    return this.events.slice(-limit).reverse();
  }

  activeAlerts(): { path: string; severity: Severity; message: string; eventId: string; simulated: boolean }[] {
    return [...this.activeNotifications.entries()].map(([path, v]) => ({ path, ...v }));
  }

  private measurementsFromAdapter(adapter: string): MeasurementId[] {
    return MEASUREMENT_IDS.filter((id) => this.cfg[id]?.adapter === adapter);
  }

  // -------------------------------------------------------------------------
  // Change listeners
  // -------------------------------------------------------------------------

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emitChange(): void {
    for (const fn of this.listeners) fn();
  }
}

function notificationLabel(path: string): string {
  if (path === "notifications.navigation.anchor") return "Anchor";
  const last = path.split(".").slice(1).join(" ");
  return last ? last.charAt(0).toUpperCase() + last.slice(1) : "Notification";
}

function notificationMeasurements(path: string): MeasurementId[] {
  if (path.startsWith("notifications.navigation.anchor")) {
    return ["navigation.anchor.currentRadius", "navigation.anchor.maxRadius", "environment.wind.speedApparent"];
  }
  return [];
}
