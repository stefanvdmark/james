import type { ZodType } from "zod";
import type { WiringBackbone, WiringDevice, WiringRun, WiringSnapshot } from "@james/marine/boat";
import { WiringBackboneSchema, WiringDeviceSchema, WiringRunSchema } from "@james/marine/boat-schema";
import { describeError } from "../adapters/common.js";

export type WiringProblem = "not_configured" | "not_installed" | "permission" | "unreachable" | "incompatible";
export class WiringUnavailable extends Error {
  constructor(readonly problem: WiringProblem, message: string) {
    super(message);
  }
}

const MAX_BYTES = 8 * 1024 * 1024;
const MAX_RECORDS = 2000;

/**
 * Read-only client for the Signal K Wiring plugin's resources. It issues GET requests
 * to the configured Signal K server and nothing else: no writes, no switching, no
 * access to the plugin's database. The token stays on the server.
 */
export class WiringClient {
  constructor(private readonly o: { url: string; token: string | null; timeoutMs?: number; clock?: () => number }) {}

  private async get(p: string): Promise<{ status: number; body: unknown }> {
    let res: Response;
    try {
      res = await fetch(this.o.url.replace(/\/+$/, "") + p, {
        method: "GET",
        headers: { Accept: "application/json", ...(this.o.token ? { Authorization: `Bearer ${this.o.token}` } : {}) },
        redirect: "error",
        signal: AbortSignal.timeout(this.o.timeoutMs ?? 8000),
      });
      if (!res.ok) {
        await res.body?.cancel();
        return { status: res.status, body: null };
      }
      const chunks: Uint8Array[] = [];
      let size = 0;
      for await (const c of res.body as unknown as AsyncIterable<Uint8Array>) {
        size += c.length;
        if (size > MAX_BYTES) throw new WiringUnavailable("incompatible", "Signal K Wiring sent more data than James accepts.");
        chunks.push(c);
      }
      const text = Buffer.concat(chunks).toString("utf8");
      try {
        return { status: res.status, body: JSON.parse(text) };
      } catch {
        throw new WiringUnavailable("incompatible", "Signal K answered with something James does not understand.");
      }
    } catch (e) {
      if (e instanceof WiringUnavailable) throw e;
      throw new WiringUnavailable("unreachable", `Signal K is not reachable: ${describeError(e)}`);
    }
  }

  async snapshot(): Promise<WiringSnapshot> {
    const warnings: string[] = [];
    let skipped = 0;
    const read = async <T>(type: string, schema: ZodType<T>, required: boolean): Promise<T[] | null> => {
      const r = await this.get(`/signalk/v2/api/resources/${type}`);
      if (r.status === 401 || r.status === 403) throw new WiringUnavailable("permission", "Signal K does not let James read the wiring records. Give the James token read access.");
      if (r.status !== 200) {
        if (required) throw new WiringUnavailable(r.status === 404 || r.status === 400 ? "not_installed" : "unreachable", r.status === 404 || r.status === 400 ? "Signal K Wiring is not installed or not enabled." : `Signal K answered with an error (${r.status}).`);
        warnings.push(`This version of Signal K Wiring does not offer ${type}.`);
        return null;
      }
      if (typeof r.body !== "object" || !r.body || Array.isArray(r.body)) {
        if (required) throw new WiringUnavailable("incompatible", "This version of Signal K Wiring answers in a way James does not understand.");
        warnings.push(`${type} could not be read.`);
        return null;
      }
      const out: T[] = [];
      const entries = Object.entries(r.body);
      for (const [id, v] of entries.slice(0, MAX_RECORDS)) {
        const p = schema.safeParse(typeof v === "object" && v ? { id, ...v } : v);
        if (p.success) out.push(p.data);
        else skipped++;
      }
      skipped += Math.max(0, entries.length - MAX_RECORDS);
      // A list in which nothing is readable is an incompatible version, not an empty boat.
      if (entries.length && !out.length) {
        if (required) throw new WiringUnavailable("incompatible", "This version of Signal K Wiring uses records James does not understand.");
        warnings.push(`${type} could not be read.`);
        return null;
      }
      if (out.length < entries.length) warnings.push(`${entries.length - out.length} record(s) in ${type} could not be read.`);
      return out;
    };
    const devices = (await read<WiringDevice>("wiringDevices", WiringDeviceSchema, true))!;
    const runs = await read<WiringRun>("wiringWireRuns", WiringRunSchema, false);
    const backbones = await read<WiringBackbone>("wiringBackbones", WiringBackboneSchema, false);
    return { fetchedAt: new Date((this.o.clock ?? Date.now)()).toISOString(), devices, runs, backbones, skipped, warnings };
  }
}
