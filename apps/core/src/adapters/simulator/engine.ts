import {
  MEASUREMENT_IDS,
  celsiusToKelvin,
  type MeasurementId,
  type ScenarioActionId,
  type ScenarioState,
  type SourceRef,
  type VesselProfile,
} from "@james/shared";
import type { IngestUpdate, MeasurementConfig, VesselStateStore } from "../../state/store.js";
import type { ScenarioDefinition } from "./scenarios.js";

/**
 * Deterministic simulator for one demo session.
 *
 * Every value is a pure function of the scenario baseline, the integrated model
 * state and simulated time. There is no randomness, so the same scenario run for
 * the same simulated duration always yields the same readings and events.
 * Time only moves when advanceTo()/skip() is called, which makes tests exact.
 */

export const SIM_ADAPTER = "simulator";
const STEP_MS = 1000;

/** Which simulated "system" a measurement appears to come from (for labelling only). */
const SIM_SOURCE: Record<MeasurementId, SourceRef> = Object.fromEntries(
  MEASUREMENT_IDS.map((id) => {
    const zigbee = id === "environment.fridge.temperature" || id === "environment.cabin.temperature";
    return [
      id,
      zigbee
        ? {
            adapter: SIM_ADAPTER,
            ref: id === "environment.fridge.temperature" ? "sensor.fridge_temperature" : "sensor.saloon_temperature",
            label: "Simulated Home Assistant (Zigbee sensor)",
          }
        : { adapter: SIM_ADAPTER, ref: id, label: "Simulated Signal K" },
    ];
  }),
) as Record<MeasurementId, SourceRef>;

export function simulatorMeasurementConfig(fridgeStaleAfterSec: number): Partial<Record<MeasurementId, MeasurementConfig>> {
  const cfg: Partial<Record<MeasurementId, MeasurementConfig>> = {};
  for (const id of MEASUREMENT_IDS) {
    cfg[id] = { adapter: SIM_ADAPTER, staleAfterSec: 30 };
  }
  cfg["environment.fridge.temperature"] = { adapter: SIM_ADAPTER, staleAfterSec: fridgeStaleAfterSec };
  cfg["environment.cabin.temperature"] = { adapter: SIM_ADAPTER, staleAfterSec: Math.max(fridgeStaleAfterSec, 60) };
  cfg["water.fresh.level"] = { adapter: SIM_ADAPTER, staleAfterSec: 60 };
  cfg["water.waste.level"] = { adapter: SIM_ADAPTER, staleAfterSec: 60 };
  return cfg;
}

interface ModelState {
  shoreConnected: boolean;
  soc: number;
  freshLevel: number;
  wasteLevel: number;
  fridgeSensorOnline: boolean;
  anchorDragStartMs: number | null;
  anchorAlarm: boolean;
}

export interface Readings {
  soc: number;
  voltage: number;
  current: number;
  shoreConnected: boolean;
  shoreW: number;
  chargerW: number;
  solarW: number;
  loadsW: number;
  freshLevel: number;
  wasteLevel: number;
  fridgeC: number;
  cabinC: number;
  windMs: number;
  depthM: number;
  anchorMaxRadius: number | null;
  anchorCurrentRadius: number | null;
}

export class ScenarioEngine {
  readonly def: ScenarioDefinition;
  readonly profile: VesselProfile;
  readonly store: VesselStateStore;
  /** Simulated time (ms). */
  now: number;
  /** Simulated time at which the visitor's scenario starts (after backfill). */
  readonly startedAt: number;
  skippedSec = 0;
  private readonly t0: number;
  private model: ModelState;
  private last: Readings | null = null;
  private readonly onTime: (t: number) => void;

  /**
   * @param onTime called with the simulated time before every step, so the store's
   *               clock (and therefore receipt times) follows simulated time.
   */
  constructor(
    def: ScenarioDefinition,
    profile: VesselProfile,
    store: VesselStateStore,
    startMs: number,
    opts: { backfillMin?: number; onTime?: (t: number) => void } = {},
  ) {
    const backfillMin = opts.backfillMin ?? 60;
    this.onTime = opts.onTime ?? (() => {});
    this.def = def;
    this.profile = profile;
    this.store = store;
    this.startedAt = startMs;
    this.t0 = startMs - backfillMin * 60_000;
    this.now = this.t0;
    this.onTime(this.now);
    const b = def.baseline;
    // Rewind the integrated quantities so that the backfilled history ends at the baseline.
    this.model = {
      shoreConnected: b.shoreConnected,
      soc: b.soc,
      freshLevel: b.freshLevel,
      wasteLevel: b.wasteLevel,
      fridgeSensorOnline: true,
      anchorDragStartMs: null,
      anchorAlarm: false,
    };
    this.store.setConnection(this.connection());
    this.calibrate(backfillMin);
    this.advanceTo(startMs);
  }

  /** Run the model once without ingesting to find starting levels that land on the baseline. */
  private calibrate(backfillMin: number): void {
    const b = this.def.baseline;
    const probe = { ...this.model };
    let socDelta = 0;
    let freshDelta = 0;
    for (let t = this.t0; t < this.t0 + backfillMin * 60_000; t += STEP_MS) {
      const r = this.compute(t, probe);
      socDelta += (r.current * (STEP_MS / 1000)) / 3600 / this.profile.battery.capacityAh;
      freshDelta += r.freshLevel - probe.freshLevel;
      probe.soc = clamp01(b.soc + socDelta);
    }
    this.model.soc = clamp01(b.soc - socDelta);
    this.model.freshLevel = clamp01(b.freshLevel - freshDelta);
  }

  connection() {
    return {
      id: SIM_ADAPTER,
      label: "Demo simulator",
      kind: "simulator" as const,
      status: "connected" as const,
      lastMessageAt: new Date(this.now).toISOString(),
      lastError: null,
      reconnectAttempts: 0,
      nextRetryAt: null,
      technical: { scenario: this.def.id, note: "Simulated Signal K and Home Assistant data" },
    };
  }

  advanceTo(targetMs: number): void {
    while (this.now + STEP_MS <= targetMs) {
      this.now += STEP_MS;
      this.onTime(this.now);
      this.step();
    }
  }

  skip(seconds: number): void {
    this.skippedSec += seconds;
    this.advanceTo(this.now + seconds * 1000);
  }

  private hour(t: number): number {
    return this.def.startHourLocal + (t - this.startedAt) / 3_600_000;
  }

  /** Pure function of model state and time. */
  private compute(t: number, m: ModelState): Readings {
    const b = this.def.baseline;
    const s = t / 1000;
    const h = this.hour(t);
    const daylight = Math.max(0, Math.sin((Math.PI * (((h % 24) + 24) % 24 - 6)) / 14));
    const solarW = b.solarPeakW * daylight * (1 + 0.08 * Math.sin(s / 97));

    // Fridge compressor: 20-minute cycle, 7 minutes on.
    const cyclePos = (s + 300) % 1200;
    const compressorOn = cyclePos < 420;
    const fridgeC = compressorOn ? b.fridgeC + 1 - (2 * cyclePos) / 420 : b.fridgeC - 1 + (2 * (cyclePos - 420)) / 780;

    // Water: 2 L draws at 10 L/min, spaced to match the scenario's usage rate.
    const tapInterval = b.waterUseLPerHour > 0 ? 3600 / (b.waterUseLPerHour / 2) : Infinity;
    const pumpOn = Number.isFinite(tapInterval) && (s + 120) % tapInterval < 12;
    const freshLevel = clamp01(m.freshLevel - (pumpOn ? 1 / 6 / this.profile.water.freshCapacityL : 0));

    const loadsW = 27 + b.lightsW + (compressorOn ? 45 : 0) + (pumpOn ? 60 : 0);
    const vEst = 13.15 + 0.5 * (m.soc - 0.5);
    let chargerW = 0;
    if (m.shoreConnected) {
      const targetA = m.soc < 0.9 ? 25 : Math.max(0.5, (25 * (1 - m.soc)) / 0.1);
      chargerW = Math.min(this.profile.charger.ratedA * 14.2, Math.max(0, targetA * vEst + loadsW - solarW));
    }
    const shoreW = m.shoreConnected ? chargerW / 0.9 + 18 : 0;
    const batteryW = chargerW + solarW - loadsW;
    const current = batteryW / vEst;
    const voltage = 13.15 + 0.5 * (m.soc - 0.5) + 0.012 * current;

    let anchorMaxRadius: number | null = null;
    let anchorCurrentRadius: number | null = null;
    if (b.anchor) {
      anchorMaxRadius = b.anchor.maxRadiusM;
      const drift = m.anchorDragStartMs !== null ? Math.min(60, ((t - m.anchorDragStartMs) / 1000) * 1.0) : 0;
      anchorCurrentRadius = Math.max(0, b.anchor.baseRadiusM + 4 * Math.sin(s / 180) + drift);
    }

    return {
      soc: m.soc,
      voltage,
      current,
      shoreConnected: m.shoreConnected,
      shoreW,
      chargerW,
      solarW,
      loadsW,
      freshLevel,
      wasteLevel: m.wasteLevel,
      fridgeC,
      cabinC: b.cabinC + 0.5 * Math.sin(s / 1500),
      windMs: Math.max(0, b.windMs + 0.8 * Math.sin(s / 37) + 0.4 * Math.sin(s / 11)),
      depthM: b.depthM + 0.05 * Math.sin(s / 53) + 0.3 * Math.sin(s / 21600),
      anchorMaxRadius,
      anchorCurrentRadius,
    };
  }

  private step(): void {
    const t = this.now;
    const r = this.compute(t, this.model);
    // Integrate
    this.model.soc = clamp01(this.model.soc + (r.current * (STEP_MS / 1000)) / 3600 / this.profile.battery.capacityAh);
    this.model.freshLevel = r.freshLevel;
    this.last = r;

    this.emit(t, r, Math.round(t / 1000));

    // Simulated anchor watch plugin behaviour: notification when outside the radius.
    if (r.anchorCurrentRadius !== null && r.anchorMaxRadius !== null) {
      if (!this.model.anchorAlarm && r.anchorCurrentRadius > r.anchorMaxRadius) {
        this.model.anchorAlarm = true;
        this.store.notify({
          path: "notifications.navigation.anchor",
          state: "alarm",
          message: `Simulated: the boat is ${Math.round(r.anchorCurrentRadius)} m from the anchor, outside the ${r.anchorMaxRadius} m alarm radius.`,
          observedAt: t,
          source: { adapter: SIM_ADAPTER, ref: "notifications.navigation.anchor", label: "Simulated anchor alarm plugin" },
          simulated: true,
        });
      }
    }
    if (Math.round(t / 1000) % 5 === 0) this.store.setConnection(this.connection());
    this.store.tick();
  }

  /**
   * Ingest the readings that report at second `s` (different sensors report at different rates).
   * `s = null` publishes the fast-reporting energy and navigation values immediately (after an action).
   */
  private emit(t: number, r: Readings, s: number | null): void {
    const updates: IngestUpdate[] = [];
    const push = (id: MeasurementId, value: number | boolean | null) =>
      updates.push({ id, value, observedAt: t, source: SIM_SOURCE[id] });

    if (s === null || s % 2 === 0) {
      push("energy.battery.house.soc", round(r.soc, 4));
      push("energy.battery.house.voltage", round(r.voltage, 2));
      push("energy.battery.house.current", round(r.current, 1));
      push("energy.shore.connected", r.shoreConnected);
      push("energy.shore.power", Math.round(r.shoreW));
      push("energy.charger.power", Math.round(r.chargerW));
      push("energy.solar.power", Math.round(r.solarW));
      push("energy.dc.loads.power", Math.round(r.loadsW));
      push("environment.wind.speedApparent", round(r.windMs, 1));
      push("environment.depth.belowTransducer", round(r.depthM, 1));
      if (r.anchorMaxRadius !== null) push("navigation.anchor.maxRadius", r.anchorMaxRadius);
      if (r.anchorCurrentRadius !== null) push("navigation.anchor.currentRadius", round(r.anchorCurrentRadius, 1));
    }
    if (s !== null && s % 10 === 0) {
      push("water.fresh.level", round(r.freshLevel, 4));
      push("water.waste.level", round(r.wasteLevel, 3));
    }
    if (s !== null && s % 30 === 0) {
      if (this.model.fridgeSensorOnline) push("environment.fridge.temperature", round(celsiusToKelvin(r.fridgeC), 2));
      push("environment.cabin.temperature", round(celsiusToKelvin(r.cabinC), 2));
    }
    if (updates.length) this.store.ingestBatch(updates);
  }

  readings(): Readings | null {
    return this.last;
  }

  act(action: ScenarioActionId): void {
    if (!this.def.actions.includes(action)) throw new ScenarioActionError(`Action ${action} is not part of this scenario.`);
    if (!this.actionEnabled(action)) throw new ScenarioActionError(`Action ${action} is not available right now.`);
    const scenarioEvent = (title: string, detail: string) =>
      this.store.addEvent({
        kind: "scenario",
        severity: "info",
        title,
        detail,
        source: { adapter: SIM_ADAPTER, ref: `action:${action}`, label: "Demo control" },
        measurementIds: [],
      });
    switch (action) {
      case "disconnect_shore":
        scenarioEvent("Simulation: shore power cut", "You disconnected shore power in the simulation.");
        this.model.shoreConnected = false;
        break;
      case "restore_shore":
        scenarioEvent("Simulation: shore power restored", "You restored shore power in the simulation.");
        this.model.shoreConnected = true;
        break;
      case "simulate_anchor_drag":
        scenarioEvent(
          "Simulation: anchor starts dragging",
          "The simulated boat now drifts away from the anchor at about 1 m/s. The simulated anchor watch will raise an alarm when it leaves the radius.",
        );
        this.model.anchorDragStartMs = this.now;
        break;
      case "reset_anchor":
        scenarioEvent("Simulation: re-anchored", "The simulated boat is back within the anchor watch radius.");
        this.model.anchorDragStartMs = null;
        if (this.model.anchorAlarm) {
          this.model.anchorAlarm = false;
          this.store.notify({
            path: "notifications.navigation.anchor",
            state: "normal",
            message: "Simulated: the boat is back within the anchor watch radius.",
            observedAt: this.now,
            source: { adapter: SIM_ADAPTER, ref: "notifications.navigation.anchor", label: "Simulated anchor alarm plugin" },
            simulated: true,
          });
        }
        break;
      case "disconnect_fridge_sensor":
        scenarioEvent(
          "Simulation: fridge sensor goes quiet",
          "The simulated Zigbee fridge sensor stops sending readings. Everything else keeps working.",
        );
        this.model.fridgeSensorOnline = false;
        break;
      case "restore_fridge_sensor":
        scenarioEvent("Simulation: fridge sensor back in range", "The simulated fridge sensor sends readings again.");
        this.model.fridgeSensorOnline = true;
        // Zigbee sensors usually report promptly after rejoining.
        this.store.ingest({
          id: "environment.fridge.temperature",
          value: round(celsiusToKelvin(this.compute(this.now, this.model).fridgeC), 2),
          observedAt: this.now,
          source: SIM_SOURCE["environment.fridge.temperature"],
        });
        break;
    }
    // Reflect the action immediately instead of waiting for the next reporting interval.
    this.emit(this.now, this.compute(this.now, this.model), null);
    this.store.tick();
  }

  actionEnabled(action: ScenarioActionId): boolean {
    switch (action) {
      case "disconnect_shore":
        return this.model.shoreConnected;
      case "restore_shore":
        return !this.model.shoreConnected;
      case "simulate_anchor_drag":
        return this.model.anchorDragStartMs === null;
      case "reset_anchor":
        return this.model.anchorDragStartMs !== null;
      case "disconnect_fridge_sensor":
        return this.model.fridgeSensorOnline;
      case "restore_fridge_sensor":
        return !this.model.fridgeSensorOnline;
    }
  }

  scenarioState(): ScenarioState {
    const labels: Record<ScenarioActionId, [string, string]> = {
      disconnect_shore: ["Disconnect shore power", "Simulate the shore supply disappearing."],
      restore_shore: ["Restore shore power", "Plug the simulated boat back in."],
      simulate_anchor_drag: ["Simulate anchor drag", "Make the simulated boat drift outside the anchor radius."],
      reset_anchor: ["Re-anchor", "Bring the simulated boat back within the radius and clear the alarm."],
      disconnect_fridge_sensor: ["Disconnect fridge sensor", "Stop the simulated fridge sensor from reporting."],
      restore_fridge_sensor: ["Restore fridge sensor", "Let the simulated fridge sensor report again."],
    };
    return {
      id: this.def.id,
      title: this.def.title,
      summary: this.def.summary,
      setting: this.def.setting,
      guide: this.def.guide,
      suggestedQuestions: this.def.suggestedQuestions,
      actions: this.def.actions.map((id) => ({
        id,
        label: labels[id][0],
        description: labels[id][1],
        enabled: this.actionEnabled(id),
      })),
      skippedSec: this.skippedSec,
      startedAt: new Date(this.startedAt).toISOString(),
    };
  }
}

export class ScenarioActionError extends Error {}

function clamp01(x: number): number {
  return Math.min(1, Math.max(0, x));
}

function round(x: number, d: number): number {
  const f = 10 ** d;
  return Math.round(x * f) / f;
}
