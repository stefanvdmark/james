import { describe, expect, it } from "vitest";
import { acceptSample, evaluateFreshness, fromWire, toWire, type DataPoint, type Sample } from "../src/model.js";

const T0 = Date.parse("2026-12-11T12:00:00Z");
const s = (value: Sample["value"], sourceTime: number | null, status: Sample["status"] = "ok"): Sample => ({ id: "navigation.speedOverGround", value, ref: "navigation.speedOverGround", sourceTime, status });

describe("acceptSample", () => {
  it("ages the first sample from its source timestamp, so cached upstream data starts out stale", () => {
    const p = acceptSample(undefined, s(3, T0 - 3600_000), "signalk", T0)!;
    expect(p.basis).toBe(T0 - 3600_000);
    expect(evaluateFreshness({ point: p, configured: true, sourceState: "connected", staleAfterSec: 10, now: T0 }).availability).toBe("stale");
  });

  it("ignores a replay (same timestamp and value) after reconnect, so old data never looks fresh", () => {
    const first = acceptSample(undefined, s(3, T0 - 60_000), "signalk", T0)!;
    expect(acceptSample(first, s(3, T0 - 60_000), "signalk", T0 + 5000)).toBeNull();
  });

  it("ages later observations from receipt time (robust to a source with a wrong clock)", () => {
    const first = acceptSample(undefined, s(3, T0 - 7200_000), "signalk", T0)!;
    const next = acceptSample(first, s(3.1, T0 - 7199_000), "signalk", T0 + 1000)!;
    expect(next.basis).toBe(T0 + 1000);
    expect(evaluateFreshness({ point: next, configured: true, sourceState: "connected", staleAfterSec: 10, now: T0 + 2000 }).availability).toBe("live");
  });

  it("rejects out-of-order (older) observations", () => {
    const first = acceptSample(undefined, s(3, T0), "signalk", T0)!;
    expect(acceptSample(first, s(2, T0 - 1000), "signalk", T0 + 10)).toBeNull();
  });

  it("distrusts source timestamps in the future (clock skew)", () => {
    const p = acceptSample(undefined, s(3, T0 + 60_000), "signalk", T0)!;
    expect(p.sourceTime).toBeNull();
    expect(p.basis).toBe(T0);
  });

  it("accepts changed values with an unchanged timestamp", () => {
    const first = acceptSample(undefined, s(3, T0), "signalk", T0)!;
    expect(acceptSample(first, s(4, T0), "signalk", T0 + 10)?.value).toBe(4);
  });

  it("accepts samples without timestamps as new observations", () => {
    const first = acceptSample(undefined, s(3, null), "homeassistant", T0)!;
    expect(acceptSample(first, s(3, null), "homeassistant", T0 + 100)?.basis).toBe(T0 + 100);
  });

  it("round-trips through the wire format", () => {
    const p = acceptSample(undefined, { ...s(3, T0), provenance: "nmea0183.GP" }, "signalk", T0)!;
    expect(fromWire(toWire(p))).toEqual(p);
  });
});

describe("evaluateFreshness", () => {
  const point = (over: Partial<DataPoint> = {}): DataPoint => ({ id: "x", value: 1, source: "signalk", ref: "x", sourceTime: T0, receivedAt: T0, basis: T0, status: "ok", ...over });
  const ev = (args: Partial<Parameters<typeof evaluateFreshness>[0]>) =>
    evaluateFreshness({ point: point(), configured: true, sourceState: "connected", staleAfterSec: 10, now: T0 + 1000, ...args });

  it("is live within the per-metric threshold, stale after it", () => {
    expect(ev({}).availability).toBe("live");
    expect(ev({ now: T0 + 10_500 }).availability).toBe("stale");
    expect(ev({ now: T0 + 10_500, staleAfterSec: 3600 }).availability).toBe("live");
  });

  it("reports not configured, waiting, unavailable and invalid distinctly", () => {
    expect(ev({ configured: false }).availability).toBe("not_configured");
    expect(ev({ point: undefined }).availability).toBe("waiting");
    expect(ev({ point: point({ value: null, status: "unavailable" }) }).availability).toBe("unavailable");
    expect(ev({ point: point({ value: null, status: "invalid" }) }).availability).toBe("invalid");
  });

  it("marks everything from a disconnected source stale, even if recent", () => {
    expect(ev({ sourceState: "disconnected" }).availability).toBe("stale");
    expect(ev({ sourceState: "auth_failed" }).reason).toMatch(/credentials/);
    expect(ev({ point: undefined, sourceState: "disconnected" }).availability).toBe("stale");
  });

  it("treats zero as a normal live value", () => {
    expect(ev({ point: point({ value: 0 }) }).availability).toBe("live");
  });
});
