import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ConfigSchema, LayoutSchema, MappingError, resolveMapping } from "../src/schema.js";
import { DEFAULT_HELM_LAYOUT, DEFAULT_LAYOUTS, DEFAULT_OVERVIEW_LAYOUT, moveWidget, splitFractions, toggleWidget } from "../src/widgets.js";
import { METRICS } from "../src/metrics.js";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../../..");

describe("mapping", () => {
  it("maps catalogue metrics to their standard Signal K paths by default", () => {
    const m = resolveMapping({});
    expect(m.bindings["navigation.speedOverGround"]).toEqual({ source: "signalk", ref: "navigation.speedOverGround", staleAfterSec: 10 });
    expect(m.bindings["energy.battery.house.voltage"]?.ref).toBe("electrical.batteries.house.voltage");
    // No source exists by convention for climate or shore power.
    expect(m.bindings["climate.saloon.temperature"]).toBeUndefined();
    expect(m.bindings["energy.shore.connected"]).toBeUndefined();
  });

  it("uses explicit Home Assistant entities and never two sources for one metric", () => {
    const m = resolveMapping({ homeassistant: { metrics: { "climate.saloon.temperature": { entityId: "sensor.saloon_climate_temperature" } } } });
    expect(m.bindings["climate.saloon.temperature"]).toMatchObject({ source: "homeassistant", ref: "sensor.saloon_climate_temperature", staleAfterSec: 3600 });
    expect(() =>
      resolveMapping({
        signalk: { metrics: { "climate.saloon.temperature": { path: "environment.inside.temperature" } } },
        homeassistant: { metrics: { "climate.saloon.temperature": { entityId: "sensor.x" } } },
      }),
    ).toThrow(MappingError);
  });

  it("lets Home Assistant take over a metric that has a standard Signal K path", () => {
    const m = resolveMapping({ homeassistant: { metrics: { "energy.battery.house.voltage": { entityId: "sensor.bmv_voltage" } } } });
    expect(m.bindings["energy.battery.house.voltage"]?.source).toBe("homeassistant");
    expect(m.signalk.has("energy.battery.house.voltage")).toBe(false);
  });

  it("supports overrides, exclusions, source filters and extra sensors", () => {
    const m = resolveMapping({
      signalk: { metrics: { "navigation.headingTrue": { path: "navigation.headingTrue", source: "can0.115", staleAfterSec: 5 } }, exclude: ["environment.depth.belowSurface"] },
      homeassistant: { metrics: { "climate.forepeak.temperature": { entityId: "sensor.forepeak_temperature" } } },
      extraMetrics: [{ id: "climate.forepeak.temperature", label: "Forepeak temperature", short: "FWD", quantity: "temperature", category: "climate", staleAfterSec: 3600 }],
    });
    expect(m.signalk.get("navigation.headingTrue")).toMatchObject({ source: "can0.115", staleAfterSec: 5 });
    expect(m.bindings["environment.depth.belowSurface"]).toBeUndefined();
    expect(m.metrics.get("climate.forepeak.temperature")?.quantity).toBe("temperature");
  });

  it("rejects unknown metrics and malformed entity ids", () => {
    expect(() => resolveMapping({ homeassistant: { metrics: { "climate.nowhere": { entityId: "sensor.x" } } } })).toThrow(/Unknown metric/);
    expect(() => resolveMapping({ homeassistant: { metrics: { "climate.saloon.temperature": { entityId: "Sensor X" } } } })).toThrow(MappingError);
  });

  it("validates the example deployment configuration", () => {
    const raw = JSON.parse(fs.readFileSync(path.join(root, "deploy/interface/james.config.example.json"), "utf8"));
    const cfg = ConfigSchema.parse(raw);
    expect(cfg.server).toMatchObject({ host: "127.0.0.1", port: 8090 });
    expect(cfg.auth.mode).toBe("password");
    expect(resolveMapping(cfg.mapping).bindings["climate.saloon.humidity"]?.source).toBe("homeassistant");
    expect(cfg.apps.map((a) => a.id)).toEqual(expect.arrayContaining(["opencpn", "freeboard-sk", "anchor-alarm", "signalk", "home-assistant", "zigbee2mqtt", "openplotter", "remote-desktop"]));
  });
});

describe("layouts", () => {
  it("default layouts are valid and only reference known metrics", () => {
    for (const l of Object.values(DEFAULT_LAYOUTS)) expect(LayoutSchema.safeParse(l).success).toBe(true);
    const ids = new Set(METRICS.map((m) => m.id));
    for (const w of DEFAULT_HELM_LAYOUT.widgets) if (w.metric) expect(ids.has(w.metric)).toBe(true);
  });

  it("the shipped JSON layout files equal the built-in defaults", () => {
    for (const kind of ["helm", "overview"] as const) {
      const file = JSON.parse(fs.readFileSync(path.join(root, `deploy/interface/layouts/${kind}.default.json`), "utf8"));
      expect(file).toEqual(DEFAULT_LAYOUTS[kind]);
    }
  });

  it("rejects duplicate widget ids, wrong versions and mismatched kinds", () => {
    const dup = { ...DEFAULT_HELM_LAYOUT, widgets: [...DEFAULT_HELM_LAYOUT.widgets, DEFAULT_HELM_LAYOUT.widgets[0]] };
    expect(LayoutSchema.safeParse(dup).success).toBe(false);
    expect(LayoutSchema.safeParse({ ...DEFAULT_HELM_LAYOUT, version: 2 }).success).toBe(false);
    expect(LayoutSchema.safeParse({ ...DEFAULT_OVERVIEW_LAYOUT, id: "helm" }).success).toBe(false);
  });

  it("reorders and toggles widgets immutably", () => {
    const moved = moveWidget(DEFAULT_HELM_LAYOUT, "sog", -1);
    expect(moved.widgets[0]!.id).toBe("sog");
    expect(DEFAULT_HELM_LAYOUT.widgets[0]!.id).toBe("wind");
    expect(moveWidget(DEFAULT_HELM_LAYOUT, "wind", -1)).toBe(DEFAULT_HELM_LAYOUT);
    const off = toggleWidget(DEFAULT_HELM_LAYOUT, "wind", false);
    expect(off.widgets.find((w) => w.id === "wind")!.enabled).toBe(false);
  });

  it("maps split presets to fractions", () => {
    expect(splitFractions("70/30")).toEqual({ chart: 0.7, instruments: 0.3 });
    expect(splitFractions("chart")).toEqual({ chart: 1, instruments: 0 });
    expect(splitFractions("instruments")).toEqual({ chart: 0, instruments: 1 });
  });
});
