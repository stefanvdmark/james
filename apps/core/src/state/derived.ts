import {
  MEASUREMENTS,
  MEASUREMENT_IDS,
  formatDuration,
  formatValue,
  type AttentionItem,
  type DerivedFacts,
  type Estimate,
  type Fact,
  type MeasurementId,
  type Quality,
  type Severity,
} from "@james/shared";
import type { VesselStateStore } from "./store.js";

const QUALITY_RANK: Record<Quality, number> = { ok: 0, stale: 1, unavailable: 2, missing: 3 };

function worst(qs: Quality[]): Quality {
  return qs.reduce<Quality>((w, q) => (QUALITY_RANK[q] > QUALITY_RANK[w] ? q : w), "ok");
}

const ESTIMATE_WINDOW_MIN = 10;

export function computeDerived(store: VesselStateStore): DerivedFacts {
  const now = store.clock();
  const profile = store.profile;
  const q = (id: MeasurementId) => store.quality(id, now).q;

  // Battery power
  const v = store.okNumber("energy.battery.house.voltage");
  const i = store.okNumber("energy.battery.house.current");
  const batteryPowerW: Fact = {
    value: v !== null && i !== null ? Math.round(v * i) : null,
    quality: worst([q("energy.battery.house.voltage"), q("energy.battery.house.current")]),
    inputs: ["energy.battery.house.voltage", "energy.battery.house.current"],
  };
  const batteryState: DerivedFacts["batteryState"] =
    i === null ? "unknown" : i > 0.5 ? "charging" : i < -0.5 ? "discharging" : "idle";

  // Anchor watch
  const anchorAlert = store.activeAlerts().find((a) => a.path.startsWith("notifications.navigation.anchor"));
  const maxRadius = store.okNumber("navigation.anchor.maxRadius");
  let anchorWatch: DerivedFacts["anchorWatch"];
  if (anchorAlert && anchorAlert.severity === "alarm") anchorWatch = "alarm";
  else if (maxRadius !== null && maxRadius > 0) anchorWatch = "active";
  else if (!store.isConfigured("navigation.anchor.maxRadius")) anchorWatch = "off";
  else if (q("navigation.anchor.maxRadius") === "missing") anchorWatch = "off";
  else anchorWatch = "unknown";

  const batteryTimeToReserve = estimateBattery(store, now);

  const freshLevel = store.okNumber("water.fresh.level");
  const freshWaterLitres: Fact = {
    value: freshLevel !== null ? Math.round(freshLevel * profile.water.freshCapacityL) : null,
    quality: q("water.fresh.level"),
    inputs: ["water.fresh.level"],
  };
  const waterUsedLastHour = estimateWaterLastHour(store, now);
  const freshWaterDaysRemaining = estimateWaterDays(store, now, freshWaterLitres.value);

  const attention = attentionItems(store, now, { batteryState, batteryTimeToReserve });
  const hasData = MEASUREMENT_IDS.some((id) => store.isConfigured(id) && q(id) !== "missing");
  const overall: DerivedFacts["overall"] = attention.some((a) => a.severity === "alarm")
    ? "alarm"
    : attention.some((a) => a.severity === "warning" || a.severity === "notice")
      ? "attention"
      : hasData
        ? "ok"
        : "unknown";

  return {
    overall,
    attention,
    batteryPowerW,
    batteryState,
    anchorWatch,
    batteryTimeToReserve,
    freshWaterLitres,
    waterUsedLastHour,
    freshWaterDaysRemaining,
  };
}

function unavailable(reason: string, unit: string, inputs: MeasurementId[], assumptions: string[] = []): Estimate {
  return { available: false, value: null, unit, reason, assumptions, inputs };
}

function estimateBattery(store: VesselStateStore, now: number): Estimate {
  const inputs: MeasurementId[] = ["energy.battery.house.soc", "energy.battery.house.current", "energy.shore.connected"];
  const { capacityAh, reserveSoc } = store.profile.battery;
  const soc = store.okNumber("energy.battery.house.soc");
  if (soc === null) {
    return unavailable("The battery state of charge is not available right now.", "h", inputs);
  }
  if (store.okValue("energy.shore.connected") === true) {
    return unavailable("Not applicable while shore power is connected.", "h", inputs);
  }
  const pts = store.history.points("energy.battery.house.current", now - ESTIMATE_WINDOW_MIN * 60_000);
  const values = pts.map((p) => p[1]);
  const needed = Math.floor((ESTIMATE_WINDOW_MIN * 60) / store.history.sampleSec);
  const present = values.filter((x): x is number => x !== null);
  if (present.length < needed) {
    const haveMin = Math.round((present.length * store.history.sampleSec) / 60);
    return unavailable(
      `Needs ${ESTIMATE_WINDOW_MIN} minutes of continuous battery current readings; ${haveMin} min available so far.`,
      "h",
      inputs,
    );
  }
  if (present.some((x) => x > 0.5)) {
    return unavailable(
      `The battery was charging during the last ${ESTIMATE_WINDOW_MIN} minutes, so there is no steady consumption to extrapolate yet.`,
      "h",
      inputs,
    );
  }
  const avg = present.reduce((a, b) => a + b, 0) / present.length;
  if (avg > -0.2) return unavailable("The battery is not being discharged noticeably.", "h", inputs);
  const usableAh = Math.max(0, (soc - reserveSoc) * capacityAh);
  const hours = usableAh / -avg;
  return {
    available: true,
    value: Math.round(hours * 10) / 10,
    unit: "h",
    reason: usableAh === 0 ? "The battery is already at or below the reserve level." : null,
    assumptions: [
      `Consumption stays at the average of the last ${ESTIMATE_WINDOW_MIN} minutes (${(-avg).toFixed(1)} A).`,
      `The battery is used down to the ${Math.round(reserveSoc * 100)}% reserve set in the vessel profile.`,
      `Capacity is ${capacityAh} Ah as configured; ageing and temperature effects are not included.`,
      "No charging from shore power or solar during this period.",
    ],
    inputs,
  };
}

function estimateWaterLastHour(store: VesselStateStore, now: number): Estimate {
  const inputs: MeasurementId[] = ["water.fresh.level"];
  const pts = store.history.points("water.fresh.level", now - 60 * 60_000);
  const present = pts.filter((p): p is [number, number] => p[1] !== null);
  const needed = Math.floor((50 * 60) / store.history.sampleSec);
  if (present.length < needed) {
    const haveMin = Math.round((present.length * store.history.sampleSec) / 60);
    return unavailable(`Needs about an hour of tank readings; ${haveMin} min available.`, "L", inputs);
  }
  let drop = 0;
  for (let k = 1; k < present.length; k++) {
    const d = present[k - 1]![1] - present[k]![1];
    if (d > 0) drop += d;
  }
  return {
    available: true,
    value: Math.round(drop * store.profile.water.freshCapacityL),
    unit: "L",
    reason: null,
    assumptions: [
      `Based on the drop in tank level over the last hour and a ${store.profile.water.freshCapacityL} L tank.`,
      "Tank senders are approximate; refilling is not counted as use.",
    ],
    inputs,
  };
}

function estimateWaterDays(store: VesselStateStore, now: number, litres: number | null): Estimate {
  const inputs: MeasurementId[] = ["water.fresh.level"];
  if (litres === null) return unavailable("The fresh water level is not available right now.", "days", inputs);
  const pts = store.history.points("water.fresh.level", now - 24 * 3600_000).filter((p) => p[1] !== null);
  const coveredH = pts.length > 1 ? (pts[pts.length - 1]![0] - pts[0]![0]) / 3600_000 : 0;
  if (coveredH < 23.5) {
    return unavailable(
      `Needs at least 24 hours of water level history because use varies through the day; ${formatDuration(coveredH * 3600)} available.`,
      "days",
      inputs,
    );
  }
  let drop = 0;
  for (let k = 1; k < pts.length; k++) {
    const d = (pts[k - 1]![1] as number) - (pts[k]![1] as number);
    if (d > 0) drop += d;
  }
  const perDay = drop * store.profile.water.freshCapacityL;
  if (perDay < 1) return unavailable("Hardly any water was used in the last 24 hours.", "days", inputs);
  return {
    available: true,
    value: Math.round((litres / perDay) * 10) / 10,
    unit: "days",
    reason: null,
    assumptions: [`Water use continues at the last 24 hours' rate (${Math.round(perDay)} L/day).`],
    inputs,
  };
}

function attentionItems(
  store: VesselStateStore,
  now: number,
  ctx: { batteryState: DerivedFacts["batteryState"]; batteryTimeToReserve: Estimate },
): AttentionItem[] {
  const items: AttentionItem[] = [];
  const add = (severity: Severity, id: string, title: string, explanation: string, measurementIds: MeasurementId[], eventIds: string[] = []) =>
    items.push({ id, severity, title, explanation, measurementIds, eventIds });

  for (const a of store.activeAlerts()) {
    add(
      a.severity,
      `alert:${a.path}`,
      a.path.startsWith("notifications.navigation.anchor")
        ? `${a.simulated ? "Simulated anchor" : "Anchor"} alarm is active`
        : `Active notification: ${a.path}`,
      a.message,
      ["navigation.anchor.currentRadius", "navigation.anchor.maxRadius"],
      [a.eventId],
    );
  }

  for (const c of store.getConnections()) {
    if (c.status === "disconnected" || c.status === "error") {
      add(
        "warning",
        `connection:${c.id}`,
        `No connection to ${c.label}`,
        `James is not receiving data from ${c.label}. Readings from it are shown as not updating.${c.lastError ? ` (${c.lastError})` : ""}`,
        [],
      );
    }
  }

  const shore = store.okValue("energy.shore.connected");
  if (shore === false) {
    const lost = store
      .recentEvents(100)
      .find((e) => e.kind === "shore_power_lost" && now - Date.parse(e.ts) < 6 * 3600_000);
    const restored = store.recentEvents(100).find((e) => e.kind === "shore_power_restored");
    if (lost && (!restored || Date.parse(restored.ts) < Date.parse(lost.ts))) {
      const current = store.okNumber("energy.battery.house.current");
      add(
        "warning",
        "shore-lost",
        "Shore power was lost — running on battery",
        `Shore power disconnected ${now - Date.parse(lost.ts) < 5000 ? "just now" : `${formatDuration((now - Date.parse(lost.ts)) / 1000)} ago`}. ${
          current !== null ? `The house battery is now ${current < 0 ? "supplying" : "receiving"} ${Math.abs(current).toFixed(1)} A.` : ""
        }`.trim(),
        ["energy.shore.connected", "energy.battery.house.current", "energy.battery.house.soc"],
        [lost.id],
      );
    }
  }

  const soc = store.okNumber("energy.battery.house.soc");
  const reserve = store.profile.battery.reserveSoc;
  if (soc !== null && soc < 0.3) {
    add(
      soc <= reserve ? "warning" : "notice",
      "battery-low",
      soc <= reserve ? "House battery at or below reserve" : "House battery is getting low",
      `State of charge is ${formatValue("energy.battery.house.soc", soc)}.`,
      ["energy.battery.house.soc"],
    );
  }
  const est = ctx.batteryTimeToReserve;
  if (est.available && est.value !== null && est.value < 6) {
    add(
      "notice",
      "battery-time",
      `About ${est.value} h until the battery reaches reserve`,
      "Estimate based on current consumption; see the assumptions on the energy page.",
      est.inputs,
    );
  }

  for (const id of MEASUREMENT_IDS) {
    const def = MEASUREMENTS[id];
    if (!def.alertOnStale || !store.isConfigured(id)) continue;
    const qq = store.quality(id, now);
    if (qq.q === "stale" && qq.r === "not_updated") {
      add(
        "warning",
        `stale:${id}`,
        `${def.label} is not updating`,
        `No new reading for ${formatDuration(qq.ageSec ?? 0)} (expected at least every ${formatDuration(store.staleAfterSec(id))}). The last value may no longer be true.`,
        [id],
      );
    } else if (qq.q === "unavailable") {
      add("warning", `unavailable:${id}`, `${def.label} is unavailable`, "The source reports no valid reading for this sensor.", [id]);
    }
  }

  const fridge = store.okNumber("environment.fridge.temperature");
  if (fridge !== null && fridge > 273.15 + 8) {
    add("warning", "fridge-warm", "Fridge is warmer than expected", `Fridge temperature is ${formatValue("environment.fridge.temperature", fridge)}.`, [
      "environment.fridge.temperature",
    ]);
  }
  const water = store.okNumber("water.fresh.level");
  if (water !== null && water < 0.15) {
    add("notice", "water-low", "Fresh water is running low", `The tank is at ${formatValue("water.fresh.level", water)}.`, ["water.fresh.level"]);
  }

  const order: Record<Severity, number> = { alarm: 0, warning: 1, notice: 2, info: 3 };
  return items.sort((a, b) => order[a.severity] - order[b.severity]);
}
