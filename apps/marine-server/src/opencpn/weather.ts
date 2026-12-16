/**
 * Weather routing support: an inventory of what OpenCPN's GRIB and Weather
 * Routing plugins have on disk (read through the bridge), and a pre-flight
 * check of a planned passage against it. James does not compute routes; the
 * plugin does.
 */
import {
  bboxOf,
  distanceNm,
  gribCovers,
  type GribFileSummary,
  type NavRoute,
  type NavWindowState,
  type PlannedWeatherRoute,
  type WeatherCheck,
  type WeatherOverview,
  type WeatherPlanInput,
} from "@james/marine";
import type { BridgeClient, BridgeFile } from "./bridge.js";
import { inspectGrib } from "./grib.js";
import { parseBoatFile, parseWrConfiguration, plannedFromGpx } from "./gpx.js";

const MAX_GRIB_BYTES = 32 * 1024 * 1024;

export class WeatherInventory {
  private gribCache = new Map<string, GribFileSummary>();
  private plannedCache = new Map<string, PlannedWeatherRoute | null>();

  constructor(private readonly clock: () => number) {}

  async overview(bridge: BridgeClient, window: NavWindowState | null, routes: NavRoute[] | null): Promise<WeatherOverview> {
    const errors: string[] = [];
    const list = async (kind: string): Promise<BridgeFile[]> => {
      try {
        return (await bridge.files(kind)).files;
      } catch (err) {
        errors.push(`${kind}: ${(err as Error).message}`);
        return [];
      }
    };
    const [gribFiles, boatFiles, polarFiles, plannedFiles, configFiles] = await Promise.all([
      list("grib"),
      list("wr_boats"),
      list("wr_polars"),
      list("wr_planned"),
      list("wr_config"),
    ]);

    // GRIB inventory, cached by name/size/mtime (headers only, files can be large).
    let gribError: string | null = null;
    const grib: GribFileSummary[] = [];
    for (const f of gribFiles.sort((a, b) => b.mtime - a.mtime).slice(0, 12)) {
      const key = `${f.name}|${f.size}|${f.mtime}`;
      let s = this.gribCache.get(key);
      if (!s) {
        if (f.size > MAX_GRIB_BYTES) {
          s = { name: f.name, size: f.size, mtime: f.mtime, status: "error", detail: "Larger than 32 MB; not inspected by James.", edition: null, centre: null, referenceTimes: [], validFrom: null, validTo: null, bbox: null, parameters: [], messages: 0 };
        } else {
          try {
            s = inspectGrib(f.name, f.size, f.mtime, await bridge.file("grib", f.name, MAX_GRIB_BYTES));
          } catch (err) {
            gribError = (err as Error).message;
            continue;
          }
        }
        this.gribCache.set(key, s);
      }
      grib.push(s);
    }

    const polarNames = polarFiles.map((p) => p.name);
    const boats: WeatherOverview["boats"] = [];
    for (const f of boatFiles.slice(0, 20)) {
      try {
        const b = parseBoatFile((await bridge.file("wr_boats", f.name, 1024 * 1024)).toString("utf8"));
        boats.push({
          name: f.name,
          valid: b.valid,
          polars: b.polars.map((p) => ({ file: p, found: polarNames.includes(p.split(/[\\/]/).pop() ?? p) })),
        });
      } catch (err) {
        errors.push(`${f.name}: ${(err as Error).message}`);
      }
    }

    let positions: WeatherOverview["positions"] = [];
    let configurations: WeatherOverview["configurations"] = [];
    const configFound = configFiles.length > 0;
    if (configFound) {
      try {
        const c = parseWrConfiguration((await bridge.file("wr_config", "WeatherRoutingConfiguration.xml", 4 * 1024 * 1024)).toString("utf8"));
        if (c) ({ positions, configurations } = c);
      } catch (err) {
        errors.push(`configuration: ${(err as Error).message}`);
      }
    }

    const planned: PlannedWeatherRoute[] = [];
    for (const f of plannedFiles.sort((a, b) => b.mtime - a.mtime).slice(0, 20)) {
      const key = `${f.name}|${f.size}|${f.mtime}`;
      if (!this.plannedCache.has(key)) {
        try {
          this.plannedCache.set(key, plannedFromGpx(f.name, f.mtime, (await bridge.file("wr_planned", f.name, 8 * 1024 * 1024)).toString("utf8")));
        } catch (err) {
          errors.push(`${f.name}: ${(err as Error).message}`);
          continue;
        }
      }
      const p = this.plannedCache.get(key);
      if (p) planned.push({ ...p, savedRouteGuid: findSaved(p, routes) });
    }

    return {
      at: this.clock(),
      bridge: true,
      plugin: { window, configFound },
      grib: { files: grib, error: gribError },
      boats,
      polars: polarNames,
      positions,
      configurations,
      planned,
      errors,
    };
  }

  /** Raw GPX of a planned route, for saving it to OpenCPN. */
  async planned(bridge: BridgeClient, file: string) {
    const buf = await bridge.file("wr_planned", file, 8 * 1024 * 1024);
    return plannedFromGpx(file, this.clock(), buf.toString("utf8"));
  }
}

export function findSaved(p: PlannedWeatherRoute, routes: NavRoute[] | null): string | null {
  if (!routes) return null;
  return routes.find((r) => r.name === p.name)?.guid ?? null;
}

/** Pre-flight checks for a passage, from real inventory data only. */
export function planChecks(o: WeatherOverview, plan: WeatherPlanInput, fix: { receivedAt: number } | null, now: number): WeatherCheck[] {
  const checks: WeatherCheck[] = [];
  const dist = distanceNm(plan.from.lat, plan.from.lon, plan.to.lat, plan.to.lon);
  checks.push({
    id: "route",
    label: "Start and destination",
    state: dist < 0.1 ? "fail" : "ok",
    detail: dist < 0.1 ? "Start and destination are the same place." : `${plan.from.label} → ${plan.to.label}: ${dist.toFixed(1)} NM in a straight line.`,
  });
  checks.push({
    id: "position",
    label: "Vessel position",
    state: fix && now - fix.receivedAt < 15_000 ? "ok" : "warn",
    detail: fix && now - fix.receivedAt < 15_000 ? "OpenCPN has a current position fix." : "OpenCPN has no current position fix. You can still plan from a named position.",
  });
  checks.push({
    id: "departure",
    label: "Departure time",
    state: plan.departure < now - 3600_000 ? "warn" : "ok",
    detail: plan.departure < now - 3600_000 ? "Departure is in the past." : new Date(plan.departure).toISOString().replace("T", " ").slice(0, 16) + " UTC",
  });

  const files = o.grib.files.filter((f) => f.status === "ok");
  if (!o.grib.files.length) {
    checks.push({ id: "grib", label: "Weather data (GRIB)", state: "fail", detail: "No GRIB files found in OpenCPN's GRIB folder. Download a forecast with the GRIB plugin first." });
  } else if (!files.length) {
    checks.push({ id: "grib", label: "Weather data (GRIB)", state: "unknown", detail: "GRIB files are present but James cannot read them (compressed or unsupported). The plugin may still use them." });
  } else {
    const margin = 0.5;
    const b = bboxOf([plan.from, plan.to])!;
    const area = { latMin: b.latMin - margin, latMax: b.latMax + margin, lonMin: b.lonMin - margin, lonMax: b.lonMax + margin };
    const hours = plan.expectedSpeedKn > 0 ? (dist * 1.3) / plan.expectedSpeedKn : 24; // 30 % allowance for tacking/diversion
    const until = plan.departure + hours * 3600_000;
    const cov = gribCovers(files, area, plan.departure, until);
    const f = cov.file;
    const hasWind = (x: GribFileSummary | null) => Boolean(x && x.parameters.includes("Wind U") && x.parameters.includes("Wind V"));
    checks.push({
      id: "grib.area",
      label: "Forecast area",
      state: cov.area ? "ok" : "fail",
      detail: f
        ? cov.area
          ? `${f.name} covers the passage area.`
          : `${f.name} does not cover the whole passage area (with ${margin}° margin). Download a larger area.`
        : "No readable forecast.",
    });
    checks.push({
      id: "grib.time",
      label: "Forecast period",
      state: cov.time ? "ok" : "fail",
      detail: f
        ? cov.time
          ? `Forecast runs until ${fmt(f.validTo)}; the passage needs about ${hours.toFixed(0)} h at ${plan.expectedSpeedKn} kn (your estimate, +30 %).`
          : `Forecast ${fmt(f.validFrom)} – ${fmt(f.validTo)} does not span departure to about ${fmt(until)} (${hours.toFixed(0)} h at ${plan.expectedSpeedKn} kn, your estimate, +30 %).`
        : "No readable forecast.",
    });
    checks.push({
      id: "grib.wind",
      label: "Wind in forecast",
      state: hasWind(f) ? "ok" : "fail",
      detail: hasWind(f) ? "Wind (U/V) is present." : "The forecast has no wind components; the plugin cannot route without wind.",
    });
    const ref = f?.referenceTimes.at(-1) ?? null;
    if (ref !== null) {
      const ageH = (now - ref) / 3600_000;
      checks.push({
        id: "grib.age",
        label: "Forecast age",
        state: ageH > 24 ? "warn" : "ok",
        detail: `Model run ${fmt(ref)} (${ageH.toFixed(0)} h ago).${ageH > 24 ? " Consider downloading a newer forecast." : ""}`,
      });
    }
  }

  const usable = o.boats.filter((b) => b.valid && b.polars.length && b.polars.every((p) => p.found));
  checks.push({
    id: "boat",
    label: "Boat and polar",
    state: usable.length ? "ok" : o.boats.length ? "warn" : "fail",
    detail: usable.length
      ? `Boat file${usable.length > 1 ? "s" : ""}: ${usable.map((b) => b.name).join(", ")}.`
      : o.boats.length
        ? "A boat file exists but its polar file was not found. Check it in the plugin's Boat dialog."
        : "No boat file in the Weather Routing plugin. Create one (Configuration → Boat) and load a polar.",
  });
  checks.push({
    id: "plugin",
    label: "Weather Routing plugin",
    state: o.plugin.window?.exists ? "ok" : "unknown",
    detail: o.plugin.window?.exists
      ? "The plugin window is open in OpenCPN."
      : "The plugin window has not been opened in this OpenCPN session. Tap its toolbar button in OpenCPN once.",
  });
  return checks;
}

function fmt(t: number | null) {
  return t === null ? "?" : new Date(t).toISOString().replace("T", " ").slice(0, 16) + " UTC";
}
