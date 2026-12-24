import { afterEach, describe, expect, it } from "vitest";
import { resolveMapping } from "@james/marine/schema";
import { DataHub } from "../src/hub.js";
import { SignalKAdapter } from "../src/adapters/signalk.js";
import { Backoff } from "../src/adapters/common.js";
import { MockSignalK, waitFor } from "./helpers.js";

const mapping = resolveMapping({});
let sk: MockSignalK;
let adapter: SignalKAdapter | null = null;
afterEach(async () => {
  await adapter?.stop();
  adapter = null;
  await sk?.stop();
});

const make = (url: string, token: string | null = null, map = mapping) => {
  const hub = new DataHub("live", map.bindings, { flushMs: 10 });
  adapter = new SignalKAdapter({ url, token, bindings: map.signalk, metrics: map.metrics, hub, backoff: new Backoff(50, 200, () => 0.5) });
  return { hub, adapter };
};

describe("Signal K adapter", () => {
  it("loads the REST snapshot, subscribes to the mapped paths only, and ingests deltas", async () => {
    sk = await new MockSignalK().start();
    const now = new Date().toISOString();
    sk.full = {
      navigation: { speedOverGround: { value: 3.2, timestamp: now, $source: "nmea0183.GP" } },
      environment: { depth: { belowTransducer: { value: 7.4, timestamp: now, $source: "nmea0183.II" } } },
    };
    const { hub, adapter: a } = make(sk.url);
    a.start();
    await waitFor(() => a.status.state === "connected");
    expect(hub.points.get("navigation.speedOverGround")?.value).toBe(3.2);
    expect(hub.points.get("environment.depth.belowTransducer")?.value).toBe(7.4);

    const sub = await waitFor(() => sk.received[0] as { context: string; subscribe: { path: string; policy: string }[] });
    expect(sub.context).toBe("vessels.self");
    const paths = sub.subscribe.map((s) => s.path);
    expect(paths).toContain("environment.wind.angleApparent");
    expect(paths).not.toContain("climate.saloon.temperature");
    expect(new Set(paths).size).toBe(paths.length);

    sk.delta([{ path: "environment.wind.angleApparent", value: -0.6 }, { path: "navigation.speedOverGround", value: 3.4 }]);
    await waitFor(() => hub.points.get("environment.wind.angleApparent"));
    expect(hub.points.get("environment.wind.angleApparent")).toMatchObject({ value: -0.6, provenance: "nmea0183.GP", source: "signalk" });
    expect(hub.points.get("navigation.speedOverGround")?.value).toBe(3.4);
    await waitFor(() => a.status.version === "2.38.0");
  });

  it("is read-only: it only ever sends a subscription", async () => {
    sk = await new MockSignalK().start();
    const { adapter: a } = make(sk.url);
    a.start();
    await waitFor(() => sk.received.length >= 1);
    await new Promise((r) => setTimeout(r, 100));
    for (const m of sk.received as Record<string, unknown>[]) {
      expect(Object.keys(m).sort()).toEqual(["context", "subscribe"]);
    }
    expect(sk.requests.every((r) => r.method === "GET")).toBe(true);
  });

  it("ignores other vessels and bad values (non-numeric is invalid, null is unavailable — never zero)", async () => {
    sk = await new MockSignalK().start();
    const { hub, adapter: a } = make(sk.url);
    a.start();
    await waitFor(() => a.status.state === "connected" && sk.sockets.size);
    await new Promise((r) => setTimeout(r, 50));
    sk.delta([{ path: "navigation.speedOverGround", value: 9.9 }], { context: "vessels.urn:mrn:imo:mmsi:999999999" });
    sk.delta([{ path: "environment.depth.belowKeel", value: "deep" }, { path: "environment.depth.belowTransducer", value: null }]);
    await waitFor(() => hub.points.get("environment.depth.belowKeel"));
    expect(hub.points.get("navigation.speedOverGround")).toBeUndefined();
    expect(hub.points.get("environment.depth.belowKeel")).toMatchObject({ value: null, status: "invalid" });
    expect(hub.points.get("environment.depth.belowTransducer")).toMatchObject({ value: null, status: "unavailable" });
  });

  it("honours a $source filter when several devices publish one path", async () => {
    sk = await new MockSignalK().start();
    const map = resolveMapping({ signalk: { metrics: { "navigation.headingTrue": { path: "navigation.headingTrue", source: "can0.115" } } } });
    const { hub, adapter: a } = make(sk.url, null, map);
    a.start();
    await waitFor(() => sk.sockets.size && a.status.state === "connected");
    await new Promise((r) => setTimeout(r, 50));
    sk.delta([{ path: "navigation.headingTrue", value: 1 }], { source: "nmea0183.GP" });
    sk.delta([{ path: "navigation.headingTrue", value: 2 }], { source: "can0.115" });
    await waitFor(() => hub.points.get("navigation.headingTrue"));
    expect(hub.points.get("navigation.headingTrue")?.value).toBe(2);
  });

  it("sends the token, and reports auth_failed (not 'disconnected') when it is rejected", async () => {
    sk = await new MockSignalK().start();
    sk.requireToken = "good";
    const bad = make(sk.url, "wrong");
    bad.adapter.start();
    await waitFor(() => bad.adapter.status.state === "auth_failed");
    expect(bad.hub.sources.get("signalk")?.detail).toMatch(/token/);
    await bad.adapter.stop();

    const good = make(sk.url, "good");
    good.adapter.start();
    await waitFor(() => good.adapter.status.state === "connected");
    expect(sk.requests.filter((r) => r.url.startsWith("/signalk")).every((r) => r.auth === "Bearer good" || r.auth === "Bearer wrong")).toBe(true);
    await waitFor(() => good.adapter.status.version === "2.38.0");
  });

  it("reconnects after the stream drops and marks the source disconnected meanwhile", async () => {
    sk = await new MockSignalK().start();
    const { hub, adapter: a } = make(sk.url);
    a.start();
    await waitFor(() => a.status.state === "connected" && sk.sockets.size === 1 && sk.received.length === 1);
    const states: string[] = [];
    hub.subscribe((m) => {
      if (m.type === "delta") for (const s of m.sources ?? []) states.push(s.state);
    });
    sk.dropClients();
    await waitFor(() => states.includes("disconnected"));
    await waitFor(() => a.status.state === "connected" && sk.sockets.size === 1);
    // "connected" is set when the client sends; the server gets the message a moment later.
    await waitFor(() => sk.received.length >= 2);
    expect(sk.received.length).toBe(2); // re-subscribed after reconnect
  });

  it("reports an unreachable server as disconnected and keeps retrying", async () => {
    const { adapter: a } = make("http://127.0.0.1:9");
    a.start();
    await waitFor(() => a.status.state === "disconnected");
    expect(a.status.detail).toMatch(/not reachable/);
  });
});
