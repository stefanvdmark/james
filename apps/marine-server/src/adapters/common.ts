/** Exponential backoff with jitter. `random` is injectable for deterministic tests. */
export class Backoff {
  attempt = 0;
  constructor(
    private readonly baseMs = 1000,
    private readonly maxMs = 30_000,
    private readonly random: () => number = Math.random,
  ) {}

  next(): number {
    const exp = Math.min(this.maxMs, this.baseMs * 2 ** this.attempt);
    this.attempt++;
    return Math.round(exp * (0.5 + this.random() * 0.5));
  }

  /** After an authentication failure: do not hammer the server. */
  max(): number {
    this.attempt++;
    return this.maxMs * 2;
  }

  reset(): void {
    this.attempt = 0;
  }
}

export interface Logger {
  info(obj: object, msg?: string): void;
  warn(obj: object, msg?: string): void;
  error?(obj: object, msg?: string): void;
}

export const silentLogger: Logger = { info() {}, warn() {} };

/** Remove credentials and query strings from a URL before showing or logging it. */
export function redactUrl(raw: string): string {
  try {
    const u = new URL(raw);
    u.username = "";
    u.password = "";
    u.search = "";
    return u.toString();
  } catch {
    return "(invalid url)";
  }
}

/** Short, secret-free description of an error. */
export function describeError(err: unknown): string {
  const e = err as { code?: string; message?: string; name?: string };
  if (e?.code === "ECONNREFUSED") return "Connection refused";
  if (e?.code === "ENOTFOUND" || e?.code === "EAI_AGAIN") return "Host not found";
  if (e?.code === "ETIMEDOUT" || e?.name === "TimeoutError" || e?.name === "AbortError") return "Timed out";
  if (e?.code === "ECONNRESET") return "Connection reset";
  if (e?.code === "EHOSTUNREACH" || e?.code === "ENETUNREACH") return "Host unreachable";
  const msg = typeof e?.message === "string" ? e.message : String(err);
  // Never echo anything that could contain a token.
  return msg.replace(/(token|bearer|password|authorization)[^\s]*/gi, "$1…").slice(0, 160);
}
