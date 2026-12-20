import { evaluateFreshness, MODE_POLICY_LABEL, type Freshness, type MetricDef, type Severity, type VesselMode } from "@james/marine";
import type { Config } from "@james/marine/schema";
import type { DataHub } from "../hub.js";
import type { NotificationEngine, RaiseInput } from "../notify/engine.js";
import type { Conditions } from "./conditions.js";

export interface RuleContext {
  hub: DataHub;
  metrics: Map<string, MetricDef>;
  rules: Config["rules"];
  mode: VesselMode;
  engine: NotificationEngine;
  conditions: Conditions;
  now: number;
  /** James start time: "waiting for first value" only counts after a grace period from here. */
  startedAt: number;
  defaultDebounceMs: number;
  /** Keys evaluated in this run (used to expire alarms whose rule no longer exists). */
  seen: Set<string>;
}

interface MetricRead {
  configured: boolean;
  f: Freshness;
  value: unknown;
  sourceConnected: boolean;
  label: string;
}

/**
 * Data from the live hub only. The demo feed is a different DataHub and never
 * reaches these rules, so simulated readings cannot raise real alarms.
 */
function read(ctx: RuleContext, id: string): MetricRead {
  const b = ctx.hub.bindings[id];
  const def = ctx.metrics.get(id);
  const label = def?.label ?? id;
  if (!b) return { configured: false, f: { availability: "not_configured", ageSec: null, reason: null }, value: null, sourceConnected: false, label };
  const src = ctx.hub.sources.get(b.source);
  const point = ctx.hub.points.get(id);
  const f = evaluateFreshness({ point, configured: true, sourceState: src?.state, staleAfterSec: b.staleAfterSec, now: ctx.now });
  return { configured: true, f, value: f.availability === "live" ? point?.value : null, sourceConnected: src?.state === "connected", label };
}

function apply(ctx: RuleContext, key: string, present: boolean | null, debounceMs: number, raise: (since: number) => Omit<RaiseInput, "dedupKey">, clearMsg?: string, clearAfterMs?: number): void {
  ctx.seen.add(key);
  const t = ctx.conditions.update(key, present, ctx.now, debounceMs, clearAfterMs ?? Math.min(debounceMs, 60_000));
  if (!t) return;
  if (t.kind === "raise" || t.kind === "hold") ctx.engine.raise({ ...raise(t.since), dedupKey: key, at: t.since });
  else ctx.engine.resolve(key, { message: clearMsg });
}

const SK_SEVERITY: Record<string, Severity | null> = { normal: null, nominal: null, alert: "WARNING", warn: "WARNING", alarm: "ALARM", emergency: "CRITICAL" };

export function evaluateDataRules(ctx: RuleContext): void {
  const r = ctx.rules;

  // --- Anchor alarm (Hoeken's Anchor Alarm publishes notifications.navigation.anchor) ---
  if (r.anchor.enabled) {
    const n = read(ctx, "notifications.navigation.anchor");
    if (n.configured) {
      const v = n.value as { state?: string; message?: string } | null;
      // Unknown, non-normal states count as an alarm; "normal"/"nominal" never do.
      const sev = v?.state ? (Object.prototype.hasOwnProperty.call(SK_SEVERITY, v.state) ? (SK_SEVERITY[v.state] ?? null) : "ALARM") : null;
      const present = n.f.availability === "live" ? sev !== null : null;
      apply(
        ctx,
        "rule:anchor.alarm",
        present,
        0,
        () => ({
          type: "anchor.alarm",
          category: "anchor",
          severity: sev ?? "ALARM",
          title: `Anchor alarm: ${v?.message || v?.state || "alarm"}`,
          message: `The anchor alarm in Signal K reports "${v?.state}"${v?.message ? `: ${v.message}` : ""}. Check the boat's position now.`,
          source: "signalk.anchor-alarm",
          subject: { kind: "metric", id: "notifications.navigation.anchor", label: "Anchor alarm" },
          link: "/anchor",
          context: { signalkState: v?.state ?? null },
        }),
        "The anchor alarm reports normal again.",
        0,
      );
    }
  }

  // --- Missing GPS position (only judged while Signal K itself is connected) ---
  if (r.gps.enabled) {
    const g = read(ctx, r.gps.metric);
    if (g.configured) {
      const startupGrace = ctx.now - ctx.startedAt < r.gps.graceSec * 1000;
      let present: boolean | null = null;
      if (g.f.availability === "live") present = false;
      else if (g.sourceConnected && !startupGrace && (g.f.availability === "stale" || g.f.availability === "waiting" || g.f.availability === "unavailable")) present = true;
      const sev = r.gps.severity[ctx.mode];
      apply(ctx, "rule:gps.missing", present, r.gps.graceSec * 1000, () => ({
        type: "gps.missing",
        category: "navigation",
        severity: sev,
        title: g.f.availability === "waiting" ? "No GPS position received" : "GPS position is not current",
        message: `Signal K is connected but has no current ${g.label.toLowerCase()} (${g.f.reason ?? g.f.availability}). Mode: ${MODE_POLICY_LABEL[ctx.mode] ?? ctx.mode}.`,
        source: "rules.gps",
        subject: { kind: "metric", id: r.gps.metric, label: g.label },
        link: "/",
        context: { mode: ctx.mode, ageSec: g.f.ageSec === null ? null : Math.round(g.f.ageSec) },
      }), "GPS position is current again.");
    }
  }

  // --- Low battery voltage (only with a mapped, live voltage) ---
  if (r.battery.enabled) {
    const b = read(ctx, r.battery.metric);
    const key = "rule:battery.low";
    const v = typeof b.value === "number" ? b.value : null;
    const raised = ctx.conditions.isRaised(key);
    const clearAbove = r.battery.clearAboveV ?? r.battery.warnBelowV + 0.2;
    const present = v === null ? null : raised ? v < clearAbove : v < r.battery.warnBelowV;
    if (b.configured) {
      apply(ctx, key, present, r.battery.debounceSec * 1000, () => ({
        type: "battery.low",
        category: "battery",
        severity: v !== null && v < r.battery.alarmBelowV ? "ALARM" : "WARNING",
        title: `Low battery voltage: ${v !== null ? v.toFixed(2) : "?"} V`,
        message: `${b.label} is ${v !== null ? v.toFixed(2) : "?"} V (warning below ${r.battery.warnBelowV} V, alarm below ${r.battery.alarmBelowV} V).`,
        source: "rules.battery",
        subject: { kind: "metric", id: r.battery.metric, label: b.label },
        link: "/systems",
        context: { voltage: v, warnBelowV: r.battery.warnBelowV, alarmBelowV: r.battery.alarmBelowV },
      }), "Battery voltage is back above the threshold.");
    }
  }

  // --- Shore power / probable loss of charging ---
  if (r.charging.enabled) {
    const expected = r.charging.modes.includes(ctx.mode);
    const shore = read(ctx, r.charging.shoreMetric);
    const cur = read(ctx, r.charging.currentMetric);
    if (shore.configured) {
      // A sensor that reports shore power: say exactly what it reports, nothing more.
      const present = !expected ? false : shore.f.availability === "live" ? shore.value === false : null;
      apply(ctx, "rule:shore.disconnected", present, r.charging.debounceSec * 1000, () => ({
        type: "shore.disconnected",
        category: "power",
        severity: "WARNING",
        title: "Shore power reported disconnected",
        message: `${shore.label} reports no shore power while the boat is in ${MODE_POLICY_LABEL[ctx.mode] ?? ctx.mode} mode.`,
        source: "rules.charging",
        subject: { kind: "metric", id: r.charging.shoreMetric, label: shore.label },
        link: "/systems",
        context: { mode: ctx.mode },
      }), "Shore power is reported connected again.");
    } else if (cur.configured) {
      // No shore sensor: infer only "probably not charging" from a sustained discharge current.
      const a = typeof cur.value === "number" ? cur.value : null;
      const present = !expected ? false : a === null ? null : a < -r.charging.dischargeAboveA;
      apply(ctx, "rule:charging.probably_lost", present, r.charging.debounceSec * 1000, (since) => ({
        type: "charging.probably_lost",
        category: "power",
        severity: "WARNING",
        title: "Battery discharging — charging has probably stopped",
        message: `${cur.label} has shown a discharge of more than ${r.charging.dischargeAboveA} A since ${new Date(since).toISOString().slice(11, 16)} UTC in ${MODE_POLICY_LABEL[ctx.mode] ?? ctx.mode} mode, where the batteries are expected to be charged. This is an inference, not a confirmed shore power loss: check the charger and shore connection.`,
        source: "rules.charging",
        subject: { kind: "metric", id: r.charging.currentMetric, label: cur.label },
        link: "/systems",
        context: { currentA: a, mode: ctx.mode, confirmed: false },
      }), "The battery is no longer discharging.");
    }
  }

  // --- Stale sensor readings ---
  if (r.staleSensors.enabled) {
    for (const id of r.staleSensors.metrics) {
      const m = read(ctx, id);
      if (!m.configured) continue;
      const startupGrace = ctx.now - ctx.startedAt < r.staleSensors.graceSec * 1000;
      // A disconnected source is reported once by its service check, not once per sensor.
      const present = !m.sourceConnected ? null : m.f.availability === "live" ? false : startupGrace ? null : m.f.availability === "stale" || m.f.availability === "waiting" || m.f.availability === "unavailable" ? true : null;
      apply(ctx, `rule:sensor.stale:${id}`, present, r.staleSensors.graceSec * 1000, () => ({
        type: "sensor.stale",
        category: "sensor",
        severity: r.staleSensors.severity,
        title: `Sensor not updating: ${m.label}`,
        message: `${m.label} has no current reading (${m.f.reason ?? m.f.availability}).`,
        source: "rules.sensors",
        subject: { kind: "metric", id, label: m.label },
        link: "/systems",
        context: { ageSec: m.f.ageSec === null ? null : Math.round(m.f.ageSec) },
      }), `${m.label} is updating again.`);
    }
  }
}
