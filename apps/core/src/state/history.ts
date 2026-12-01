import type { MeasurementId } from "@james/shared";

/**
 * Bounded, fixed-interval history of fresh measurement values.
 * Only values with quality "ok" are recorded; gaps are stored as null so charts
 * and estimates never treat stale data as a real observation.
 */
export class HistoryBuffer {
  readonly sampleSec: number;
  readonly maxSamples: number;
  private readonly times: number[] = [];
  private readonly series = new Map<MeasurementId, (number | null)[]>();

  constructor(sampleSec: number, retentionMin: number) {
    this.sampleSec = sampleSec;
    this.maxSamples = Math.max(2, Math.ceil((retentionMin * 60) / sampleSec));
  }

  push(ts: number, sample: Partial<Record<MeasurementId, number | null>>): void {
    this.times.push(ts);
    const index = this.times.length - 1;
    for (const [id, v] of Object.entries(sample) as [MeasurementId, number | null][]) {
      let arr = this.series.get(id);
      if (!arr) {
        arr = new Array<number | null>(index).fill(null);
        this.series.set(id, arr);
      }
      arr.push(v);
    }
    for (const arr of this.series.values()) while (arr.length < this.times.length) arr.push(null);
    if (this.times.length > this.maxSamples) {
      const drop = this.times.length - this.maxSamples;
      this.times.splice(0, drop);
      for (const arr of this.series.values()) arr.splice(0, drop);
    }
  }

  /** Points [ts, value] for one measurement since `sinceMs`. */
  points(id: MeasurementId, sinceMs: number): [number, number | null][] {
    const arr = this.series.get(id);
    if (!arr) return [];
    const out: [number, number | null][] = [];
    for (let i = 0; i < this.times.length; i++) {
      const t = this.times[i]!;
      if (t >= sinceMs) out.push([t, arr[i] ?? null]);
    }
    return out;
  }

  get size(): number {
    return this.times.length;
  }
}
