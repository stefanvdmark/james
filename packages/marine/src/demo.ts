/**
 * Demo Mode simulator.
 *
 * Deterministic (no Math.random): every value is a function of simulated time
 * plus integrated state (position, battery charge, boat-speed lag), so tests and
 * screenshots are reproducible. Values are physically consistent: apparent wind
 * is the vector sum of true wind and boat motion, SOG/COG include leeway and a
 * tidal current, and the battery integrates solar input against loads.
 *
 * The simulator only produces samples for a separate demo data hub. It never
 * publishes into Signal K, NMEA 2000 or Home Assistant.
 */
import type { PointStatus, PointValue, Sample } from "./model.js";
import { celsiusToKelvin, degToRad, knotsToMs, normalize180, normalize360, radToDeg } from "./units.js";

export type DemoScenario = "sailing" | "anchored";
export const DEMO_SCENARIOS: { id: DemoScenario; label: string; description: string }[] = [
  { id: "sailing", label: "Sailing", description: "Close reach on starboard tack in 12–17 knots, solar charging." },
  { id: "anchored", label: "At anchor", description: "Swinging at anchor in a fresh breeze with the anchor watch on." },
];

const EARTH_R = 6_371_000;
const BATTERY_AH = 280;
const DRAFT_OFFSET_M = 1.5;

/** Channels and their reporting interval (seconds), like real instruments. */
const CHANNELS: Record<string, number> = {
  nav: 0.5,
  wind: 0.5,
  depth: 1,
  energy: 2,
  anchor: 1,
  climate: 30,
  tanks: 60,
};

export class DemoSimulator {
  t = 0;
  private lat: number;
  private lon: number;
  private stwKn = 5;
  private soc = 0.86;
  private freshLevel = 0.64;
  private lastEmit: Record<string, number> = {};
  readonly anchor = { lat: 52.5772, lon: 4.6021 };

  constructor(readonly scenario: DemoScenario, public startWallMs: number) {
    if (scenario === "anchored") {
      this.lat = this.anchor.lat;
      this.lon = this.anchor.lon;
      this.stwKn = 0;
      this.soc = 0.78;
    } else {
      this.lat = 52.4615;
      this.lon = 4.3121;
    }
  }

  // --- environment -------------------------------------------------------

  twdDeg(t = this.t): number {
    const base = this.scenario === "anchored" ? 250 : 225;
    return normalize360(base + 8 * Math.sin((2 * Math.PI * t) / 600) + 3 * Math.sin((2 * Math.PI * t) / 97));
  }

  twsKn(t = this.t): number {
    const base = this.scenario === "anchored" ? 17 : 14;
    const gust = 0.9 * Math.sin(t / 7.3) + 0.6 * Math.sin(t / 3.1) + 0.4 * Math.sin(t / 1.7);
    return Math.max(0, base + 2.5 * Math.sin((2 * Math.PI * t) / 420) + gust);
  }

  headingDeg(t = this.t): number {
    if (this.scenario === "anchored") {
      // Head to wind, sailing around the anchor (typical yaw ±25°, ~90 s period).
      return normalize360(this.twdDeg(t) + 25 * Math.sin((2 * Math.PI * t) / 90));
    }
    const yaw = 3 * Math.sin(t / 5.7) + 1.5 * Math.sin(t / 2.3);
    return normalize360(this.twdDeg(t) - 55 + yaw);
  }

  /** Simple polar: boat speed through water for a true wind angle/speed, in knots. */
  static polarKn(twaDeg: number, twsKn: number): number {
    const a = Math.abs(twaDeg);
    if (a < 30) return 0.15 * twsKn * (a / 30);
    const shape = Math.pow(Math.max(0, Math.sin(degToRad(Math.min(a, 150)) * 1.1)), 0.6);
    return Math.min(7.8, 0.8 * Math.pow(twsKn, 0.8) * shape);
  }

  // --- integration --------------------------------------------------------

  step(dtSec: number): void {
    const t1 = this.t + dtSec;
    const hdg = this.headingDeg(t1);
    const twa = normalize180(this.twdDeg(t1) - hdg);
    const target = this.scenario === "anchored" ? 0 : DemoSimulator.polarKn(twa, this.twsKn(t1));
    // First-order lag: a yacht does not change speed instantly.
    this.stwKn += (target - this.stwKn) * Math.min(1, dtSec / 8);
    if (this.scenario === "anchored") {
      const p = this.anchoredPosition(t1);
      this.lat = p.lat;
      this.lon = p.lon;
    } else {
      const { sogKn, cogDeg } = this.overGround(hdg, twa);
      const d = knotsToMs(sogKn) * dtSec;
      this.lat += radToDeg((d * Math.cos(degToRad(cogDeg))) / EARTH_R);
      this.lon += radToDeg((d * Math.sin(degToRad(cogDeg))) / (EARTH_R * Math.cos(degToRad(this.lat))));
    }
    const { current } = this.energy(t1);
    this.soc = Math.min(1, Math.max(0.05, this.soc + (current * dtSec) / 3600 / BATTERY_AH));
    this.freshLevel = Math.max(0.05, this.freshLevel - dtSec * 0.0000015);
    this.t = t1;
  }

  /** Leeway to leeward and a tidal current set 040° at 0.4 kn. */
  overGround(hdgDeg: number, twaDeg: number): { sogKn: number; cogDeg: number } {
    const leeway = this.scenario === "anchored" ? 0 : -Math.sign(twaDeg) * 3;
    const course = degToRad(hdgDeg + leeway);
    const setR = degToRad(40);
    const drift = 0.4;
    const n = this.stwKn * Math.cos(course) + drift * Math.cos(setR);
    const e = this.stwKn * Math.sin(course) + drift * Math.sin(setR);
    return { sogKn: Math.hypot(n, e), cogDeg: normalize360(radToDeg(Math.atan2(e, n))) };
  }

  anchoredPosition(t: number): { lat: number; lon: number; radius: number } {
    const radius = 24 + 5 * Math.sin((2 * Math.PI * t) / 180);
    // Boat lies downwind of the anchor, swinging with the yaw.
    const bearingFromAnchor = degToRad(this.twdDeg(t) + 180 - 20 * Math.sin((2 * Math.PI * t) / 90));
    const dLat = (radius * Math.cos(bearingFromAnchor)) / EARTH_R;
    const dLon = (radius * Math.sin(bearingFromAnchor)) / (EARTH_R * Math.cos(degToRad(this.anchor.lat)));
    return { lat: this.anchor.lat + radToDeg(dLat), lon: this.anchor.lon + radToDeg(dLon), radius };
  }

  /** Apparent wind from true wind (water-referenced) and boat speed through water. */
  static apparent(twaDeg: number, twsKn: number, stwKn: number): { awaDeg: number; awsKn: number } {
    const a = degToRad(twaDeg);
    // Boat frame: x forward, y starboard. Wind *from* angle a moves toward a + 180°.
    const ax = -twsKn * Math.cos(a) - stwKn;
    const ay = -twsKn * Math.sin(a);
    return { awsKn: Math.hypot(ax, ay), awaDeg: radToDeg(Math.atan2(-ay, -ax)) };
  }

  energy(t = this.t): { solarW: number; loadsW: number; current: number; voltage: number } {
    const cloud = 0.75 + 0.25 * Math.sin(t / 37) * Math.sin(t / 113);
    const solarW = Math.max(0, (this.scenario === "anchored" ? 60 : 150) + 110 * Math.sin((2 * Math.PI * t) / 1800)) * cloud;
    const fridgeOn = Math.sin((2 * Math.PI * t) / 600) > 0.1;
    const loadsW = 38 + (fridgeOn ? 48 : 0) + (this.scenario === "anchored" ? 12 : 22);
    const restV = 12.0 + 1.25 * this.soc;
    const current = (solarW - loadsW) / restV;
    const voltage = restV + current * 0.012;
    return { solarW, loadsW, current, voltage };
  }

  // --- output -------------------------------------------------------------

  /**
   * Samples due at the current simulated time. `force` returns every channel
   * (used for the initial snapshot).
   */
  samples(force = false): Sample[] {
    const out: Sample[] = [];
    const wall = this.startWallMs + this.t * 1000;
    const due = (ch: string) => {
      const last = this.lastEmit[ch];
      if (force || last === undefined || this.t - last >= CHANNELS[ch]! - 1e-9) {
        this.lastEmit[ch] = this.t;
        return true;
      }
      return false;
    };
    const add = (id: string, value: PointValue, status: PointStatus = "ok") =>
      out.push({ id, value, ref: `demo:${id}`, provenance: "James demo simulator", sourceTime: wall, status: value === null && status === "ok" ? "unavailable" : status });

    const hdg = this.headingDeg();
    const twd = this.twdDeg();
    const tws = this.twsKn();
    const twa = normalize180(twd - hdg);
    const { awaDeg, awsKn } = DemoSimulator.apparent(twa, tws, this.stwKn);
    const { sogKn, cogDeg } = this.overGround(hdg, twa);
    const variation = 1.6; // degrees east, North Sea

    if (due("nav")) {
      add("navigation.position", { latitude: this.lat, longitude: this.lon });
      add("navigation.speedOverGround", knotsToMs(this.scenario === "anchored" ? 0.1 + 0.25 * Math.abs(Math.sin(this.t / 13)) : sogKn));
      add("navigation.speedThroughWater", knotsToMs(this.stwKn));
      add("navigation.courseOverGroundTrue", degToRad(this.scenario === "anchored" ? normalize360(hdg + 90 * Math.sin(this.t / 31)) : cogDeg));
      add("navigation.courseOverGroundMagnetic", degToRad(normalize360((this.scenario === "anchored" ? hdg : cogDeg) - variation)));
      add("navigation.headingTrue", degToRad(hdg));
      add("navigation.headingMagnetic", degToRad(normalize360(hdg - variation)));
      add("performance.velocityMadeGood", this.scenario === "anchored" ? null : knotsToMs(this.stwKn * Math.cos(degToRad(twa))));
    }
    if (due("wind")) {
      add("environment.wind.speedApparent", knotsToMs(awsKn));
      add("environment.wind.angleApparent", degToRad(awaDeg));
      add("environment.wind.speedTrue", knotsToMs(tws));
      add("environment.wind.angleTrueWater", degToRad(twa));
      add("environment.wind.directionTrue", degToRad(twd));
    }
    if (due("depth")) {
      const dbt = this.scenario === "anchored" ? 5.4 + 0.3 * Math.sin(this.t / 40) : 19 + 4 * Math.sin(this.t / 300) + 0.3 * Math.sin(this.t / 11);
      add("environment.depth.belowTransducer", dbt);
      add("environment.depth.belowKeel", dbt - DRAFT_OFFSET_M);
      add("environment.water.temperature", celsiusToKelvin(11.4 + 0.2 * Math.sin(this.t / 700)));
    }
    if (due("energy")) {
      const e = this.energy();
      add("energy.battery.house.voltage", e.voltage);
      add("energy.battery.house.current", e.current);
      add("energy.battery.house.stateOfCharge", this.soc);
      add("energy.battery.house.timeRemaining", e.current < -0.05 ? ((this.soc - 0.2) * BATTERY_AH * 3600) / -e.current : null);
      add("energy.solar.power", e.solarW);
      add("energy.shore.connected", false);
    }
    if (due("anchor")) {
      if (this.scenario === "anchored") {
        const p = this.anchoredPosition(this.t);
        add("navigation.anchor.state", "on");
        add("navigation.anchor.position", { latitude: this.anchor.lat, longitude: this.anchor.lon });
        add("navigation.anchor.currentRadius", p.radius);
        add("navigation.anchor.maxRadius", 45);
        const bearing = normalize360(radToDeg(Math.atan2((this.anchor.lon - this.lon) * Math.cos(degToRad(this.lat)), this.anchor.lat - this.lat)));
        add("navigation.anchor.bearingTrue", degToRad(bearing));
        add("notifications.navigation.anchor", { state: "normal", message: "Watching" });
      } else {
        add("navigation.anchor.state", "off");
        add("navigation.anchor.position", null);
        add("navigation.anchor.currentRadius", null);
        add("navigation.anchor.maxRadius", null);
        add("navigation.anchor.bearingTrue", null);
        add("notifications.navigation.anchor", { state: "normal", message: "Off" });
      }
    }
    if (due("climate")) {
      add("climate.saloon.temperature", celsiusToKelvin(20.2 + 0.6 * Math.sin(this.t / 1200)));
      add("climate.saloon.humidity", 0.64 + 0.03 * Math.sin(this.t / 900));
    }
    if (due("tanks")) {
      add("water.fresh.level", this.freshLevel);
      add("water.waste.level", 0.18);
    }
    return out;
  }
}
