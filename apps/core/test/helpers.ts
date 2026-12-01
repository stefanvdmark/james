import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig, type Config } from "../src/config.js";
import { VesselStateStore, type MeasurementConfig } from "../src/state/store.js";
import { loadDemoFixtures } from "../src/adapters/simulator/scenarios.js";
import type { MeasurementId, VesselProfile } from "@james/shared";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
export const FIXTURES = path.join(ROOT, "fixtures");

export function tmpDir(prefix = "james-test-"): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export function testConfig(env: Record<string, string> = {}): Config {
  return loadConfig({
    JAMES_FIXTURES_DIR: FIXTURES,
    JAMES_STATIC_DIR: path.join(tmpDir(), "no-static"),
    JAMES_LOG_LEVEL: "silent",
    JAMES_DATA_DIR: tmpDir(),
    ...env,
  } as NodeJS.ProcessEnv);
}

export const profile: VesselProfile = loadDemoFixtures(FIXTURES).profile;

/** A store with a manual clock, for deterministic quality tests. */
export function manualStore(measurements: Partial<Record<MeasurementId, MeasurementConfig>>, start = Date.parse("2026-06-01T12:00:00Z")) {
  let now = start;
  let n = 0;
  const store = new VesselStateStore({
    profile,
    simulated: false,
    clock: () => now,
    measurements,
    eventLimit: 50,
    history: { sampleSec: 30, retentionMin: 120 },
    idGen: () => `evt_${++n}`,
  });
  return {
    store,
    advance: (ms: number) => {
      now += ms;
    },
    now: () => now,
  };
}

export function waitFor(cond: () => boolean, timeoutMs = 5000, stepMs = 20): Promise<void> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const tick = () => {
      if (cond()) return resolve();
      if (Date.now() - started > timeoutMs) return reject(new Error("waitFor timed out"));
      setTimeout(tick, stepMs);
    };
    tick();
  });
}

export const ORIGIN = "http://localhost:80";
export const json = { "content-type": "application/json", origin: ORIGIN };
