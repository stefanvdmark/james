import crypto from "node:crypto";

const N = 16384;
const R = 8;
const P = 1;
const KEYLEN = 32;

/** scrypt$N$r$p$salt$hash — colon-free so it survives shell/Compose interpolation. */
export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, KEYLEN, { N, r: R, p: P });
  return ["scrypt", N, R, P, salt.toString("base64url"), hash.toString("base64url")].join("$");
}

export function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;
  const [, n, r, p, salt, hash] = parts;
  try {
    const expected = Buffer.from(hash!, "base64url");
    const actual = crypto.scryptSync(password, Buffer.from(salt!, "base64url"), expected.length, { N: Number(n), r: Number(r), p: Number(p) });
    return crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

/** In-memory sessions; only a SHA-256 of the cookie token is kept. */
export class Sessions {
  private sessions = new Map<string, number>();
  constructor(private readonly ttlMs: number, private readonly clock: () => number = Date.now) {}

  private key(token: string): string {
    return crypto.createHash("sha256").update(token).digest("hex");
  }

  create(): string {
    const token = crypto.randomBytes(32).toString("base64url");
    this.sessions.set(this.key(token), this.clock() + this.ttlMs);
    if (this.sessions.size > 500) this.sweep();
    return token;
  }

  valid(token: string | undefined): boolean {
    if (!token || token.length > 100) return false;
    const exp = this.sessions.get(this.key(token));
    if (!exp) return false;
    if (exp < this.clock()) {
      this.sessions.delete(this.key(token));
      return false;
    }
    return true;
  }

  revoke(token: string | undefined): void {
    if (token) this.sessions.delete(this.key(token));
  }

  sweep(): void {
    const now = this.clock();
    for (const [k, exp] of this.sessions) if (exp < now) this.sessions.delete(k);
  }
}

/** Fixed-window limiter (login attempts). */
export class Limiter {
  private hits = new Map<string, { n: number; reset: number }>();
  constructor(private readonly max: number, private readonly windowMs: number, private readonly clock: () => number = Date.now) {}
  take(key: string): boolean {
    const now = this.clock();
    const h = this.hits.get(key);
    if (!h || h.reset < now) {
      this.hits.set(key, { n: 1, reset: now + this.windowMs });
      if (this.hits.size > 1000) for (const [k, v] of this.hits) if (v.reset < now) this.hits.delete(k);
      return true;
    }
    h.n++;
    return h.n <= this.max;
  }
}
