/** Exponential backoff with jitter. `random` is injectable for deterministic tests. */
export class Backoff {
  attempt = 0;
  constructor(
    private readonly baseMs = 1000,
    private readonly maxMs = 60_000,
    private readonly random: () => number = Math.random,
  ) {}

  next(): number {
    const exp = Math.min(this.maxMs, this.baseMs * 2 ** this.attempt);
    this.attempt++;
    return Math.round(exp * (0.5 + this.random() * 0.5));
  }

  /** Delay to use after an authentication failure: do not hammer the server. */
  max(): number {
    this.attempt++;
    return this.maxMs;
  }

  reset(): void {
    this.attempt = 0;
  }
}
