import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { writeJsonAtomic } from "./persist.js";

/**
 * Vessel identity for events and the heartbeat. Taken from `vessel.id` when the
 * configuration sets one; otherwise generated once and kept in the data
 * directory, so every installation is distinct without vessel-specific code.
 */
export function vesselId(configured: string | undefined, dataDir: string): string {
  if (configured) return configured;
  const file = path.join(dataDir, "identity.json");
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8")) as { vesselId?: unknown };
    if (typeof raw.vesselId === "string" && /^[A-Za-z0-9._:-]{3,80}$/.test(raw.vesselId)) return raw.vesselId;
  } catch {
    /* first start */
  }
  const id = `james-${crypto.randomUUID()}`;
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o750 });
  writeJsonAtomic(file, { vesselId: id, createdAt: new Date().toISOString() });
  return id;
}
