import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { inspectGrib } from "../src/opencpn/grib.js";
import { parseBoatFile, parseGpxRoute, parseWrConfiguration, plannedFromGpx } from "../src/opencpn/gpx.js";
import { apiKeyForPin } from "../src/opencpn/rest.js";
import { versionFromTitle } from "../src/opencpn/controller.js";
import { planChecks } from "../src/opencpn/weather.js";
import type { GribFileSummary, WeatherOverview } from "@james/marine";
import { BOAT_XML, grib1Message, grib2Message, WR_CONFIG, WR_GPX } from "./opencpn-fixtures.js";

const REF = new Date(Date.UTC(2026, 5, 1, 6, 0));

describe("GRIB inventory", () => {
  it("reads GRIB2 run time, valid times, area and parameters", () => {
    const b = Buffer.concat([
      grib2Message({ ref: REF, la1: 56, la2: 50, lo1: -2, lo2: 8, fields: [{ cat: 2, num: 2, hour: 0 }, { cat: 2, num: 3, hour: 0 }] }),
      grib2Message({ ref: REF, la1: 56, la2: 50, lo1: -2, lo2: 8, fields: [{ cat: 2, num: 2, hour: 72 }, { cat: 3, num: 1, hour: 72 }] }),
    ]);
    const s = inspectGrib("gfs.grb2", b.length, 0, b);
    expect(s.status).toBe("ok");
    expect(s.edition).toBe(2);
    expect(s.centre).toBe("NCEP (US)");
    expect(s.referenceTimes).toEqual([REF.getTime()]);
    expect(s.validFrom).toBe(REF.getTime());
    expect(s.validTo).toBe(REF.getTime() + 72 * 3600_000);
    expect(s.bbox).toEqual({ latMin: 50, latMax: 56, lonMin: -2, lonMax: 8 });
    expect(s.parameters).toEqual(["Pressure (MSL)", "Wind U", "Wind V"]);
    expect(s.messages).toBe(4);
  });

  it("reads GRIB1 (also gzip-compressed)", () => {
    const b = Buffer.concat([
      grib1Message({ ref: REF, param: 33, hour: 0, la1: 60, la2: 45, lo1: -10, lo2: 10 }),
      grib1Message({ ref: REF, param: 34, hour: 48, la1: 60, la2: 45, lo1: -10, lo2: 10 }),
    ]);
    const s = inspectGrib("x.grb.gz", 0, 0, gzipSync(b));
    expect(s.status).toBe("ok");
    expect(s.edition).toBe(1);
    expect(s.bbox).toEqual({ latMin: 45, latMax: 60, lonMin: -10, lonMax: 10 });
    expect(s.validTo! - s.validFrom!).toBe(48 * 3600_000);
    expect(s.parameters).toEqual(["Wind U", "Wind V"]);
  });

  it("does not invent anything for bzip2, garbage or truncated files", () => {
    expect(inspectGrib("a.bz2", 3, 0, Buffer.from("BZh91AY")).status).toBe("compressed");
    const g = inspectGrib("bad.grb", 10, 0, Buffer.from("not a grib file at all"));
    expect(g.status).toBe("error");
    expect(g.bbox).toBeNull();
    const full = grib2Message({ ref: REF, la1: 56, la2: 50, lo1: -2, lo2: 8, fields: [{ cat: 2, num: 2, hour: 0 }] });
    expect(inspectGrib("t.grb2", 0, 0, full.subarray(0, 40)).status).toBe("error");
  });

  it("handles grids crossing the prime meridian in 0–360 notation", () => {
    const b = grib2Message({ ref: REF, la1: 55, la2: 50, lo1: 350, lo2: 10, fields: [{ cat: 2, num: 2, hour: 0 }] });
    expect(inspectGrib("a", 0, 0, b).bbox).toEqual({ latMin: 50, latMax: 55, lonMin: -10, lonMax: 10 });
  });
});

describe("Weather Routing exports", () => {
  it("parses the plugin's GPX and derives times only from what it records", () => {
    const r = parseGpxRoute(WR_GPX)!;
    expect(r.name).toBe("WXRoute_06-01-26_10-00_IJmuiden_Lowestoft");
    expect(r.start).toBe("IJmuiden");
    expect(r.guid).toBe("7f0c2a10-aaaa-bbbb-cccc-000000000001");
    expect(r.points).toHaveLength(4);
    const p = plannedFromGpx("a.gpx", 1, WR_GPX)!;
    const dep = Date.UTC(2026, 5, 1, 8);
    expect(p.departure).toBe(dep);
    // etd of point 1 (10:00 local, +02:00) is the time at point 0 = departure → offset calibrated
    expect(p.points[0]!.time).toBe(dep);
    expect(p.points[1]!.time).toBe(dep + 4 * 3600_000);
    // point 2: derived from leg length / recorded leg speed (7 kn), as the plugin computed it
    const derived = p.points[2]!.time!;
    expect(derived).toBeGreaterThan(p.points[1]!.time!);
    expect(p.points[3]!.time).toBeNull(); // destination marker: not recorded
    expect(p.arrival).toBe(derived);
    expect(p.warnings.join(" ")).toMatch(/not recorded/);
    expect(p.maxLegSpeedKn).toBe(7);
    // average speed only over the timed stretch, so it matches the recorded leg speeds
    expect(p.avgSpeedKn!).toBeGreaterThan(6.4);
    expect(p.avgSpeedKn!).toBeLessThan(7.1);
  });

  it("refuses to show times when the export's times are inconsistent", () => {
    const bad = WR_GPX.replace('etd="2026-06-01T10:00:00"', 'etd="2026-06-01T10:07:13"');
    const p = plannedFromGpx("a.gpx", 1, bad)!;
    expect(p.points.every((x) => x.time === null)).toBe(true);
    expect(p.durationH).toBeNull();
  });

  it("reads positions/configurations and boat files", () => {
    const c = parseWrConfiguration(WR_CONFIG)!;
    expect(c.positions[1]).toEqual({ name: "Lowestoft & harbour", lat: 52.475, lon: 1.76 });
    expect(c.configurations[0]!.values.MaxTrueWindKnots).toBe("25");
    expect(parseWrConfiguration("<x/>")).toBeNull();
    expect(parseBoatFile(BOAT_XML)).toEqual({ valid: true, polars: ["first27.pol"] });
    expect(parseBoatFile("<other/>").valid).toBe(false);
  });
});

describe("OpenCPN REST and version helpers", () => {
  it("derives the REST api key like OpenCPN's Pincode::Hash", () => {
    // sha256("1234") = 03ac674216f3e15c761ee1a5e255f067953623c8b388b4459e13f978d7c846f4
    expect(apiKeyForPin("1234")).toBe("03ac674216f3");
    expect(() => apiKeyForPin("12a4")).toThrow();
  });
  it("reads the OpenCPN version from the main window title", () => {
    expect(versionFromTitle("OpenCPN 5.8.4")).toBe("5.8.4");
    expect(versionFromTitle("OpenCPN 5.12.4 - chart")).toBe("5.12.4");
    expect(versionFromTitle(null)).toBeNull();
  });
});

describe("weather plan checks", () => {
  const H = 3600_000;
  const t0 = Date.UTC(2026, 5, 1, 6, 0);
  const grib = (over: Partial<GribFileSummary>): GribFileSummary => ({
    name: "f.grb2", size: 1, mtime: t0, status: "ok", detail: null, edition: 2, centre: "NCEP",
    referenceTimes: [t0], validFrom: t0, validTo: t0 + 48 * H,
    bbox: { latMin: 50, latMax: 55, lonMin: 0, lonMax: 6 }, parameters: ["Wind U", "Wind V"], messages: 2, ...over,
  });
  const overview = (over: Partial<WeatherOverview>): WeatherOverview => ({
    at: t0, bridge: true, plugin: { window: null, configFound: true }, grib: { files: [grib({})], error: null },
    boats: [{ name: "Boat.xml", polars: [{ file: "first27.pol", found: true }], valid: true }], polars: ["first27.pol"],
    positions: [], configurations: [], planned: [], errors: [], ...over,
  });
  const plan = { from: { lat: 52.46, lon: 4.55, label: "IJmuiden" }, to: { lat: 52.47, lon: 1.76, label: "Lowestoft" }, departure: t0 + 2 * H, expectedSpeedKn: 5, preset: "balanced" as const };
  const state = (o: WeatherOverview, id: string, p = plan) => planChecks(o, p, null, t0 + H).find((c) => c.id === id)?.state;

  it("passes a covering forecast with boat and polar", () => {
    const o = overview({});
    for (const id of ["grib.area", "grib.time", "grib.wind", "grib.age", "boat"]) expect(state(o, id)).toBe("ok");
    expect(state(o, "plugin")).toBe("unknown"); // window never opened: James does not pretend it is ready
  });
  it("flags a missing polar, a too-small area, a too-short forecast and missing wind", () => {
    expect(state(overview({ boats: [{ name: "Boat.xml", polars: [{ file: "gone.pol", found: false }], valid: true }] }), "boat")).toBe("warn");
    expect(state(overview({ grib: { files: [grib({ bbox: { latMin: 52, latMax: 53, lonMin: 3, lonMax: 6 } })], error: null } }), "grib.area")).toBe("fail");
    expect(state(overview({ grib: { files: [grib({ validTo: t0 + 6 * H })], error: null } }), "grib.time")).toBe("fail");
    expect(state(overview({ grib: { files: [grib({ parameters: ["Pressure"] })], error: null } }), "grib.wind")).toBe("fail");
    expect(state(overview({ grib: { files: [grib({ referenceTimes: [t0 - 48 * H] })], error: null } }), "grib.age")).toBe("warn");
  });
  it("does not inspect compressed GRIBs but does not call them missing either", () => {
    expect(state(overview({ grib: { files: [grib({ status: "compressed", bbox: null, validFrom: null, validTo: null })], error: null } }), "grib")).toBe("unknown");
  });
});
