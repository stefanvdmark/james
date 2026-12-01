import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import type { Db } from "../db/database.js";

const N = 2 ** 15;
const R = 8;
const P = 1;
const KEYLEN = 32;
const MAXMEM = 64 * 1024 * 1024;

/**
 * Format: scrypt:N:r:p:salt(base64url):hash(base64url).
 * ":" separators (not "$") so the value survives Docker Compose/Portainer variable interpolation.
 */
export function hashPassword(password: string): string {
  if (password.length < 10) throw new Error("Use a password of at least 10 characters.");
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, KEYLEN, { N, r: R, p: P, maxmem: MAXMEM });
  return `scrypt:${N}:${R}:${P}:${salt.toString("base64url")}:${hash.toString("base64url")}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.trim().split(":");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;
  const [, n, r, p, saltB64, hashB64] = parts as [string, string, string, string, string, string];
  const expected = Buffer.from(hashB64, "base64url");
  if (expected.length !== KEYLEN || password.length > 1024) return false;
  const actual = scryptSync(password, Buffer.from(saltB64, "base64url"), expected.length, {
    N: Number(n),
    r: Number(r),
    p: Number(p),
    maxmem: MAXMEM,
  });
  return timingSafeEqual(expected, actual);
}

const sha = (t: string) => createHash("sha256").update(t).digest("hex");

/** Server-side onboard sessions. Only a hash of the cookie token is stored. */
export class AuthSessions {
  constructor(
    private readonly db: Db,
    private readonly ttlHours: number,
    private readonly clock: () => number = Date.now,
  ) {}

  create(): string {
    const token = randomBytes(32).toString("base64url");
    const now = this.clock();
    this.db
      .prepare("INSERT INTO auth_sessions (token_hash, created_at, expires_at, last_seen_at) VALUES (?, ?, ?, ?)")
      .run(sha(token), new Date(now).toISOString(), new Date(now + this.ttlHours * 3600_000).toISOString(), new Date(now).toISOString());
    this.db.prepare("DELETE FROM auth_sessions WHERE expires_at < ?").run(new Date(now).toISOString());
    return token;
  }

  /** Returns a stable key for the session (the token hash) or null. */
  validate(token: string | undefined): string | null {
    if (!token || token.length > 100) return null;
    const h = sha(token);
    const row = this.db.prepare("SELECT expires_at FROM auth_sessions WHERE token_hash = ?").get(h) as { expires_at: string } | undefined;
    if (!row || Date.parse(row.expires_at) < this.clock()) return null;
    return h;
  }

  revoke(token: string | undefined): void {
    if (!token) return;
    this.db.prepare("DELETE FROM auth_sessions WHERE token_hash = ?").run(sha(token));
  }

  revokeAll(): number {
    return this.db.prepare("DELETE FROM auth_sessions").run().changes;
  }
}
