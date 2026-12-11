import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { hashPassword, Limiter, Sessions, verifyPassword } from "../src/auth.js";
import { ConfigError, loadConfig } from "../src/config.js";
import { DataHub } from "../src/hub.js";
import { StateStore } from "../src/persist.js";
import { Backoff, redactUrl } from "../src/adapters/common.js";
import { interpretSignalK } from "../src/adapters/values.js";
import type { StreamMessage } from "@james/marine";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "james-unit-"));

describe("auth", () => {
  it("hashes with scrypt and verifies in constant time", () => {
    const h = hashPassword("s3cret!");
    expect(h).toMatch(/^scrypt\$/);
    expect(h).not.toContain("s3cret!");
    expect(verifyPassword("s3cret!", h)).toBe(true);
    expect(verifyPassword("s3cret", h)).toBe(false);
    expect(verifyPassword("x", "garbage")).toBe(false);
  });

  it("expires and revokes sessions", () => {
    let now = 0;
    const s = new Sessions(1000, () => now);
    const t = s.create();
    expect(s.valid(t)).toBe(true);
    now = 1001;
    expect(s.valid(t)).toBe(false);
    const t2 = s.create();
    s.revoke(t2);
    expect(s.valid(t2)).toBe(false);
    expect(s.valid(undefined)).toBe(false);
  });

  it("limits attempts per key within a window", () => {
    let now = 0;
    const l = new Limiter(2, 1000, () => now);
    expect(l.take("a")).toBe(true);
    expect(l.take("a")).toBe(true);
    expect(l.take("a")).toBe(false);
    expect(l.take("b")).toBe(true);
    now = 1001;
    expect(l.take("a")).toBe(true);
  });
});

describe("config", () => {
  const write = (dir: string, cfg: unknown, secrets?: unknown) => {
    fs.writeFileSync(path.join(dir, "james.config.json"), JSON.stringify(cfg));
    if (secrets) fs.writeFileSync(path.join(dir, "secrets.json"), JSON.stringify(secrets), { mode: 0o600 });
    return { JAMES_CONFIG: path.join(dir, "james.config.json") };
  };

  it("requires a password hash in password mode", () => {
    const d = tmp();
    expect(() => loadConfig(write(d, {}), d)).toThrow(ConfigError);
    expect(loadConfig(write(d, {}, { passwordHash: hashPassword("x") }), d).config.server).toMatchObject({ host: "127.0.0.1", port: 8090 });
  });

  it("refuses auth mode none on a non-loopback address", () => {
    const d = tmp();
    expect(() => loadConfig(write(d, { auth: { mode: "none" }, server: { host: "0.0.0.0" } }), d)).toThrow(/loopback/);
    expect(loadConfig(write(d, { auth: { mode: "none" } }), d).warnings.join()).toMatch(/anyone who can reach/);
  });

  it("warns about a world-readable secrets file and loads a mapping file", () => {
    const d = tmp();
    const env = write(d, { mapping: "mapping.json" }, { passwordHash: hashPassword("x") });
    fs.chmodSync(path.join(d, "secrets.json"), 0o644);
    fs.writeFileSync(path.join(d, "mapping.json"), JSON.stringify({ homeassistant: { metrics: { "climate.saloon.temperature": { entityId: "sensor.t" } } } }));
    const c = loadConfig(env, d);
    expect(c.warnings.join()).toMatch(/chmod 600/);
    expect(c.mapping.bindings["climate.saloon.temperature"]?.source).toBe("homeassistant");
  });

  it("applies JAMES_PORT and rejects nonsense", () => {
    const d = tmp();
    const env = write(d, {}, { passwordHash: hashPassword("x") });
    expect(loadConfig({ ...env, JAMES_PORT: "8091" }, d).config.server.port).toBe(8091);
    expect(() => loadConfig({ ...env, JAMES_PORT: "eighty" }, d)).toThrow(ConfigError);
  });

  it("rejects an unknown vnc upstream scheme (no generic proxy)", () => {
    const d = tmp();
    expect(() => loadConfig(write(d, { vnc: { upstream: "http://example.com" } }, { passwordHash: hashPassword("x") }), d)).toThrow(ConfigError);
  });
});

describe("state store", () => {
  it("survives restarts and ignores a corrupt file", () => {
    const d = tmp();
    const a = new StateStore(d, () => Date.parse("2026-12-11T10:00:00Z"));
    a.setMode("at_anchor");
    const b = new StateStore(d);
    expect(b.mode).toMatchObject({ mode: "at_anchor", changedAt: "2026-12-11T10:00:00.000Z" });
    fs.writeFileSync(path.join(d, "layouts.json"), "{not json");
    expect(new StateStore(d).layout("helm").id).toBe("helm");
    expect(fs.statSync(path.join(d, "vessel-mode.json")).mode & 0o777).toBe(0o640);
  });
});

describe("data hub", () => {
  it("coalesces updates and only accepts the authoritative source", async () => {
    const hub = new DataHub("live", { a: { source: "signalk", ref: "x.a", staleAfterSec: 10 } }, { flushMs: 20 });
    const msgs: StreamMessage[] = [];
    hub.subscribe((m) => msgs.push(m));
    expect(hub.ingest("homeassistant", [{ id: "a", value: 1, ref: "x", sourceTime: null, status: "ok" }])).toBe(0);
    expect(hub.ingest("signalk", [{ id: "nope", value: 1, ref: "x", sourceTime: null, status: "ok" }])).toBe(0);
    hub.ingest("signalk", [{ id: "a", value: 1, ref: "x.a", sourceTime: null, status: "ok" }]);
    hub.ingest("signalk", [{ id: "a", value: 2, ref: "x.a", sourceTime: null, status: "ok" }]);
    await new Promise((r) => setTimeout(r, 60));
    const deltas = msgs.filter((m) => m.type === "delta");
    expect(deltas).toHaveLength(1);
    expect(deltas[0]!.type === "delta" && deltas[0]!.points[0]!.v).toBe(2);
    hub.stop();
  });
});

describe("helpers", () => {
  it("redacts credentials from URLs", () => {
    expect(redactUrl("ws://user:pw@host:3000/x?token=abc")).toBe("ws://host:3000/x");
  });
  it("backs off exponentially with a cap", () => {
    const b = new Backoff(1000, 8000, () => 1);
    expect([b.next(), b.next(), b.next(), b.next(), b.next()]).toEqual([1000, 2000, 4000, 8000, 8000]);
    b.reset();
    expect(b.next()).toBe(1000);
  });
  it("interprets Signal K leaf values strictly", () => {
    expect(interpretSignalK("speed", 0)).toEqual({ value: 0, status: "ok" });
    expect(interpretSignalK("speed", null)).toEqual({ value: null, status: "unavailable" });
    expect(interpretSignalK("speed", "3")).toEqual({ value: null, status: "invalid" });
    expect(interpretSignalK("position", { latitude: 52.1, longitude: 4.3 }).status).toBe("ok");
    expect(interpretSignalK("position", { latitude: 152.1, longitude: 4.3 }).status).toBe("invalid");
    expect(interpretSignalK("text", "on")).toEqual({ value: "on", status: "ok" });
  });
});
