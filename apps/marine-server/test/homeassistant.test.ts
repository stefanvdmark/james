import { afterEach, describe, expect, it } from "vitest";
import { resolveMapping } from "@james/marine/schema";
import { DataHub } from "../src/hub.js";
import { HA_ALLOWED_MESSAGES, HomeAssistantAdapter, interpretHa } from "../src/adapters/homeassistant.js";
import { Backoff } from "../src/adapters/common.js";
import { MockHomeAssistant, waitFor } from "./helpers.js";
import { METRIC_BY_ID } from "@james/marine";

const mapping = resolveMapping({
  homeassistant: {
    metrics: {
      "climate.saloon.temperature": { entityId: "sensor.saloon_climate_temperature" },
      "climate.saloon.humidity": { entityId: "sensor.saloon_climate_humidity" },
    },
  },
});

let ha: MockHomeAssistant;
let adapter: HomeAssistantAdapter | null = null;
afterEach(async () => {
  await adapter?.stop();
  adapter = null;
  await ha?.stop();
});

const make = (token: string | null) => {
  const hub = new DataHub("live", mapping.bindings, { flushMs: 10 });
  adapter = new HomeAssistantAdapter({ url: ha.url, token, bindings: mapping.homeassistant, metrics: mapping.metrics, hub, backoff: new Backoff(50, 200, () => 0.5) });
  return { hub, adapter };
};

describe("Home Assistant adapter", () => {
  it("authenticates, subscribes to the mapped entities only, and converts units", async () => {
    ha = await new MockHomeAssistant().start();
    const lu = new Date(Date.now() - 30_000).toISOString();
    ha.states = [
      { entity_id: "sensor.saloon_climate_temperature", state: "19.6", attributes: { unit_of_measurement: "°C", device_class: "temperature" }, last_updated: lu },
      { entity_id: "sensor.saloon_climate_humidity", state: "64", attributes: { unit_of_measurement: "%", device_class: "humidity" }, last_updated: lu },
      { entity_id: "sensor.other", state: "1", attributes: {}, last_updated: lu },
    ];
    const { hub, adapter: a } = make(ha.token);
    a.start();
    await waitFor(() => hub.points.get("climate.saloon.humidity"));
    const sub = ha.received.find((m) => m.type === "subscribe_entities")!;
    expect(sub.entity_ids).toEqual(["sensor.saloon_climate_temperature", "sensor.saloon_climate_humidity"]);
    expect(hub.points.get("climate.saloon.temperature")?.value).toBeCloseTo(292.75);
    expect(hub.points.get("climate.saloon.humidity")?.value).toBeCloseTo(0.64);
    expect(hub.points.get("climate.saloon.temperature")?.sourceTime).toBe(Date.parse(lu));
    expect(a.status).toMatchObject({ state: "connected", version: "2026.12.0" });

    ha.change("sensor.saloon_climate_temperature", "unavailable", Date.now() / 1000);
    await waitFor(() => hub.points.get("climate.saloon.temperature")?.status === "unavailable");
    expect(hub.points.get("climate.saloon.temperature")?.value).toBeNull();
  });

  it("never sends anything outside the read-only allowlist", async () => {
    ha = await new MockHomeAssistant().start();
    const { adapter: a } = make(ha.token);
    a.start();
    await waitFor(() => ha.received.some((m) => m.type === "subscribe_entities"));
    for (const m of ha.received) expect(HA_ALLOWED_MESSAGES.has(m.type)).toBe(true);
    expect([...HA_ALLOWED_MESSAGES]).not.toContain("call_service");
    expect(() => (a as unknown as { send(m: { type: string }): void }).send({ type: "call_service" })).toThrow(/read-only/);
  });

  it("reports a rejected token as auth_failed", async () => {
    ha = await new MockHomeAssistant().start();
    const { adapter: a } = make("wrong");
    a.start();
    await waitFor(() => a.status.state === "auth_failed");
  });

  it("does not connect without a token", async () => {
    ha = await new MockHomeAssistant().start();
    const { adapter: a } = make(null);
    a.start();
    expect(a.status.state).toBe("not_configured");
    await new Promise((r) => setTimeout(r, 100));
    expect(ha.received).toHaveLength(0);
  });

  it("discovers candidate sensors with their units", async () => {
    ha = await new MockHomeAssistant().start();
    ha.states = [
      { entity_id: "sensor.saloon_climate_temperature", state: "19.6", attributes: { unit_of_measurement: "°C", device_class: "temperature", friendly_name: "Saloon climate Temperature" }, last_updated: new Date().toISOString() },
      { entity_id: "light.cabin", state: "on", attributes: {}, last_updated: new Date().toISOString() },
    ];
    const { adapter: a } = make(ha.token);
    a.start();
    await waitFor(() => a.status.state === "connected");
    const found = await a.discover();
    expect(found).toEqual([expect.objectContaining({ entityId: "sensor.saloon_climate_temperature", unit: "°C", deviceClass: "temperature" })]);
  });
});

describe("interpretHa", () => {
  const temp = METRIC_BY_ID.get("climate.saloon.temperature")!;
  const b = { entityId: "sensor.t" };
  it("marks a value in an unexpected unit invalid instead of guessing", () => {
    expect(interpretHa(temp, { s: "20", a: {} }, b)).toEqual({ value: null, status: "invalid" });
    expect(interpretHa(temp, { s: "20", a: { unit_of_measurement: "%" } }, b)).toEqual({ value: null, status: "invalid" });
    expect(interpretHa(temp, { s: "abc", a: { unit_of_measurement: "°C" } }, b).status).toBe("invalid");
    expect(interpretHa(temp, { s: "unknown", a: { unit_of_measurement: "°C" } }, b).status).toBe("unavailable");
  });
  it("reads attributes with an explicitly configured unit", () => {
    const r = interpretHa(temp, { s: "on", a: { temperature: 21 } }, { entityId: "climate.x", attribute: "temperature", unit: "°C" });
    expect(r.value).toBeCloseTo(294.15);
    expect(interpretHa(temp, { s: "on", a: { temperature: 21 } }, { entityId: "climate.x", attribute: "temperature" }).status).toBe("invalid");
  });
});
