import { describe, expect, it } from "vitest";
import { containsBBox, distanceNm, etaAtSog, fitPpm, gribCovers, isWeatherRoutingName, remainingRouteNm, routeLengthNm, WEATHER_PRESETS, WEATHER_PRESET_FIELDS, type GribFileSummary, type NavRoute } from "../src/navigation.js";

const route: NavRoute = {
  guid: "r",
  name: "r",
  start: "",
  end: "",
  description: "",
  active: true,
  visible: true,
  pointCount: 3,
  points: [
    { guid: "a", name: "A", lat: 52, lon: 4, active: false, time: null },
    { guid: "b", name: "B", lat: 52.1, lon: 4, active: true, time: null },
    { guid: "c", name: "C", lat: 52.2, lon: 4, active: false, time: null },
  ],
  distanceNm: null,
  weatherRouting: false,
};

describe("navigation helpers", () => {
  it("computes great-circle distances in NM", () => {
    expect(distanceNm(52, 4, 53, 4)).toBeCloseTo(60.04, 1); // 1° of latitude ≈ 60 NM
    expect(routeLengthNm(route.points)).toBeCloseTo(12.0, 1);
    expect(routeLengthNm([route.points[0]!])).toBeNull();
  });

  it("remaining distance = OpenCPN's DTW + legs after the active waypoint; null when unknown", () => {
    expect(remainingRouteNm(route, "b", 2)).toBeCloseTo(2 + 6.0, 1);
    expect(remainingRouteNm(route, null, 2)).toBeNull();
    expect(remainingRouteNm(route, "b", null)).toBeNull();
    expect(remainingRouteNm(route, "zzz", 2)).toBeNull();
  });

  it("ETA only at a meaningful speed", () => {
    expect(etaAtSog(6, 6, 0)).toBe(3600_000);
    expect(etaAtSog(6, 0.2, 0)).toBeNull();
    expect(etaAtSog(null, 6, 0)).toBeNull();
  });

  it("recognises Weather Routing export names", () => {
    expect(isWeatherRoutingName("WXRoute_06-01-26_10-00_A_B")).toBe(true);
    expect(isWeatherRoutingName("Harbour run")).toBe(false);
  });

  it("fits a bbox into a viewport", () => {
    const ppm = fitPpm({ latMin: 52, latMax: 52.01, lonMin: 4, lonMax: 4.02 }, 1000, 700);
    expect(ppm).toBeGreaterThan(0.1);
    expect(ppm).toBeLessThan(10);
  });

  it("checks GRIB coverage in area and time", () => {
    const f: GribFileSummary = { name: "g", size: 1, mtime: 0, status: "ok", detail: null, edition: 2, centre: null, referenceTimes: [0], validFrom: 0, validTo: 100, bbox: { latMin: 50, latMax: 56, lonMin: -2, lonMax: 8 }, parameters: [], messages: 1 };
    const area = { latMin: 51, latMax: 53, lonMin: 1, lonMax: 5 };
    expect(gribCovers([f], area, 10, 90)).toMatchObject({ area: true, time: true });
    expect(gribCovers([f], area, 10, 200)).toMatchObject({ area: true, time: false });
    expect(gribCovers([f], { ...area, lonMin: -5 }, 10, 90).area).toBe(false);
    expect(containsBBox({ latMin: 0, latMax: 60, lonMin: 170, lonMax: 190 }, { latMin: 10, latMax: 20, lonMin: 175, lonMax: -175 })).toBe(true);
  });

  it("presets only use fields the Weather Routing plugin has", () => {
    const keys = WEATHER_PRESET_FIELDS.map((f) => f.key).sort();
    for (const p of WEATHER_PRESETS) expect(Object.keys(p.values).sort()).toEqual(keys);
  });
});
