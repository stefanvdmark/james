/**
 * Small in-memory sliding-window limiter keyed by string (IP, session, "global").
 * Bounded: the oldest keys are dropped when maxKeys is exceeded.
 */
export class RateLimiter {
  private readonly hits = new Map<string, number[]>();
  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    private readonly clock: () => number = Date.now,
    private readonly maxKeys = 50_000,
  ) {}

  /** Records a hit and returns true when allowed. */
  take(key: string): boolean {
    const now = this.clock();
    const arr = (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs);
    if (arr.length >= this.limit) {
      this.hits.set(key, arr);
      return false;
    }
    arr.push(now);
    this.hits.delete(key);
    this.hits.set(key, arr);
    if (this.hits.size > this.maxKeys) {
      const oldest = this.hits.keys().next().value;
      if (oldest !== undefined) this.hits.delete(oldest);
    }
    return true;
  }

  /** Checks without recording. */
  check(key: string): boolean {
    const now = this.clock();
    const arr = (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs);
    return arr.length < this.limit;
  }

  sweep(): void {
    const now = this.clock();
    for (const [k, arr] of this.hits) {
      const kept = arr.filter((t) => now - t < this.windowMs);
      if (kept.length === 0) this.hits.delete(k);
      else this.hits.set(k, kept);
    }
  }

  get size(): number {
    return this.hits.size;
  }
}
