import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import type { HistoryRange, HistoryResponse, HistorySeries } from "@james/marine";
import { silentLogger, type Logger } from "../adapters/common.js";

export interface HistoryOptions {
  fineStepSec: number;
  fineRetentionHours: number;
  coarseStepSec: number;
  coarseRetentionDays: number;
  clock?: () => number;
  log?: Logger;
}

/** Aggregates of one series in one tier: fixed-size ring of buckets (no growth). */
class Ring {
  readonly idx: Float64Array;
  readonly sum: Float64Array;
  readonly min: Float32Array;
  readonly max: Float32Array;
  readonly n: Uint32Array;
  constructor(readonly size: number) {
    this.idx = new Float64Array(size).fill(-1);
    this.sum = new Float64Array(size);
    this.min = new Float32Array(size);
    this.max = new Float32Array(size);
    this.n = new Uint32Array(size);
  }

  add(bucket: number, v: number, count = 1, mn = v, mx = v): void {
    const slot = bucket % this.size;
    if (this.idx[slot] !== bucket) {
      if (this.idx[slot]! > bucket) return; // older than what the slot holds: outside retention
      this.idx[slot] = bucket;
      this.sum[slot] = 0;
      this.n[slot] = 0;
      this.min[slot] = mn;
      this.max[slot] = mx;
    }
    this.sum[slot]! += v * count;
    this.n[slot]! += count;
    if (mn < this.min[slot]!) this.min[slot] = mn;
    if (mx > this.max[slot]!) this.max[slot] = mx;
  }

  get(bucket: number): { avg: number; min: number; max: number; n: number } | null {
    const slot = bucket % this.size;
    if (this.idx[slot] !== bucket || !this.n[slot]) return null;
    return { avg: this.sum[slot]! / this.n[slot]!, min: this.min[slot]!, max: this.max[slot]!, n: this.n[slot]! };
  }
}

interface Tier {
  stepMs: number;
  size: number;
  series: Map<string, Ring>;
}

interface SeriesMeta {
  label: string;
  unit: HistorySeries["unit"];
}

const r2 = (v: number) => Math.round(v * 100) / 100;

/**
 * Local metric history for the Reliability graphs, without a database.
 *
 * Every sample is folded into two tiers of fixed-size ring buffers
 * (default 5-minute buckets for 48 h and 1-hour buckets for 30 days), keeping
 * average, minimum, maximum and count. Memory and disk use are bounded by the
 * configuration, not by uptime. Missing buckets stay missing (shown as gaps).
 *
 * The rings are written to one gzip-compressed JSON file at an interval
 * (default 15 min) and at shutdown, so a sample does not cause a disk write.
 */
export class HistoryStore {
  private tiers: { fine: Tier; coarse: Tier };
  private meta = new Map<string, SeriesMeta>();
  readonly file: string;
  private readonly clock: () => number;
  private readonly log: Logger;
  writes = 0;
  lastBytes = 0;

  constructor(dataDir: string, private readonly o: HistoryOptions) {
    this.file = path.join(dataDir, "history.json.gz");
    this.clock = o.clock ?? Date.now;
    this.log = o.log ?? silentLogger;
    this.tiers = {
      fine: { stepMs: o.fineStepSec * 1000, size: Math.ceil((o.fineRetentionHours * 3600) / o.fineStepSec) + 1, series: new Map() },
      coarse: { stepMs: o.coarseStepSec * 1000, size: Math.ceil((o.coarseRetentionDays * 86_400) / o.coarseStepSec) + 1, series: new Map() },
    };
  }

  define(id: string, label: string, unit: SeriesMeta["unit"]): void {
    this.meta.set(id, { label, unit });
  }

  private ring(t: Tier, id: string): Ring {
    let r = t.series.get(id);
    if (!r) t.series.set(id, (r = new Ring(t.size)));
    return r;
  }

  add(id: string, value: number | null | undefined, at = this.clock()): void {
    if (value === null || value === undefined || !Number.isFinite(value)) return; // no data is not zero
    for (const t of [this.tiers.fine, this.tiers.coarse]) this.ring(t, id).add(Math.floor(at / t.stepMs), value);
  }

  seriesIds(): string[] {
    return [...new Set([...this.tiers.fine.series.keys(), ...this.tiers.coarse.series.keys()])];
  }

  query(range: HistoryRange, ids?: string[]): HistoryResponse {
    const now = this.clock();
    const spanMs = range === "24h" ? 86_400_000 : range === "7d" ? 7 * 86_400_000 : 30 * 86_400_000;
    const tier = range === "24h" ? this.tiers.fine : this.tiers.coarse;
    const last = Math.floor(now / tier.stepMs);
    const first = Math.floor((now - spanMs) / tier.stepMs) + 1;
    const wanted = (ids ?? this.seriesIds()).filter((id) => tier.series.has(id));
    const series: HistorySeries[] = wanted.map((id) => {
      const ring = tier.series.get(id)!;
      const s: HistorySeries = { id, label: this.meta.get(id)?.label ?? id, unit: this.meta.get(id)?.unit ?? "%", t: [], avg: [], min: [], max: [] };
      for (let b = first; b <= last; b++) {
        const v = ring.get(b);
        s.t.push(b * tier.stepMs);
        s.avg.push(v ? r2(v.avg) : null);
        s.min.push(v ? r2(v.min) : null);
        s.max.push(v ? r2(v.max) : null);
      }
      return s;
    });
    return { range, stepSec: tier.stepMs / 1000, from: first * tier.stepMs, to: (last + 1) * tier.stepMs, series };
  }

  /** Share (0..1) of buckets with data whose average is ≥ 0.5, over the last `hours` (availability series). */
  availability(id: string, hours: number): number | null {
    const tier = hours <= 48 ? this.tiers.fine : this.tiers.coarse;
    const ring = tier.series.get(id);
    if (!ring) return null;
    const last = Math.floor(this.clock() / tier.stepMs);
    const first = last - Math.ceil((hours * 3600_000) / tier.stepMs) + 1;
    let sum = 0;
    let n = 0;
    for (let b = first; b <= last; b++) {
      const v = ring.get(b);
      if (v) {
        sum += v.avg * v.n;
        n += v.n;
      }
    }
    return n ? sum / n : null;
  }

  // --- persistence ---------------------------------------------------------

  private exportTier(t: Tier) {
    const out: Record<string, { first: number; n: number[]; s: number[]; mn: number[]; mx: number[] }> = {};
    for (const [id, ring] of t.series) {
      let lo = Infinity;
      let hi = -Infinity;
      for (let i = 0; i < ring.size; i++) {
        const b = ring.idx[i]!;
        if (b >= 0 && ring.n[i]) {
          lo = Math.min(lo, b);
          hi = Math.max(hi, b);
        }
      }
      if (!Number.isFinite(lo)) continue;
      const e = { first: lo, n: [] as number[], s: [] as number[], mn: [] as number[], mx: [] as number[] };
      for (let b = lo; b <= hi; b++) {
        const v = ring.get(b);
        e.n.push(v?.n ?? 0);
        e.s.push(v ? r2(v.avg) : 0);
        e.mn.push(v ? r2(v.min) : 0);
        e.mx.push(v ? r2(v.max) : 0);
      }
      out[id] = e;
    }
    return { stepMs: t.stepMs, series: out };
  }

  save(): void {
    const data = { version: 1, savedAt: new Date(this.clock()).toISOString(), fine: this.exportTier(this.tiers.fine), coarse: this.exportTier(this.tiers.coarse) };
    const gz = zlib.gzipSync(JSON.stringify(data), { level: 6 });
    const tmp = `${this.file}.${process.pid}.tmp`;
    try {
      fs.writeFileSync(tmp, gz, { mode: 0o640 });
      fs.renameSync(tmp, this.file);
      this.writes++;
      this.lastBytes = gz.length;
    } catch (err) {
      this.log.warn({ area: "history", error: (err as Error).message }, "Could not save the metric history");
    }
  }

  load(): void {
    let raw: Buffer;
    try {
      raw = fs.readFileSync(this.file);
    } catch {
      return;
    }
    try {
      const data = JSON.parse(zlib.gunzipSync(raw).toString("utf8")) as {
        version: number;
        fine?: { stepMs: number; series: Record<string, { first: number; n: number[]; s: number[]; mn: number[]; mx: number[] }> };
        coarse?: { stepMs: number; series: Record<string, { first: number; n: number[]; s: number[]; mn: number[]; mx: number[] }> };
      };
      if (data.version !== 1) return;
      for (const key of ["fine", "coarse"] as const) {
        const src = data[key];
        const t = this.tiers[key];
        // A changed step size makes old buckets meaningless: start that tier afresh.
        if (!src || src.stepMs !== t.stepMs) continue;
        for (const [id, e] of Object.entries(src.series)) {
          const ring = this.ring(t, id);
          e.n.forEach((n, i) => {
            if (n > 0) ring.add(e.first + i, e.s[i]!, n, e.mn[i]!, e.mx[i]!);
          });
        }
      }
    } catch (err) {
      this.log.warn({ area: "history", error: (err as Error).message }, "Metric history file unreadable; starting a new history");
    }
  }

  /** Approximate heap held by the rings (bytes). */
  memoryBytes(): number {
    let n = 0;
    for (const t of [this.tiers.fine, this.tiers.coarse]) n += t.series.size * t.size * (8 + 8 + 4 + 4 + 4);
    return n;
  }
}
