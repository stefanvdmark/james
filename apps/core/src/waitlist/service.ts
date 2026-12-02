import { WAITLIST_CONSENT_VERSION, WaitlistRequestSchema, isValidEmail, normalizeEmail } from "@james/shared";
import type { Db } from "../db/database.js";
import type { NewsletterSync } from "../newsletter/sync.js";

export type WaitlistResult =
  | { ok: true }
  | { ok: false; status: 400; error: string; field?: string };

export interface WaitlistRow {
  email: string;
  created_at: string;
  consent_updates: number;
  consent_version: string;
  consent_at: string;
  pilot_interest: number;
  name: string;
  boat_type: string;
  equipment: string;
  source: string;
}

/** Strip control characters and collapse whitespace in free-text fields. */
function clean(s: string, max: number): string {
  return s
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

/** Bounded, non-identifying source label: a slug-like campaign/referrer host, nothing more. */
export function cleanSource(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, "")
    .slice(0, 100);
}

export class WaitlistService {
  constructor(
    private readonly db: Db,
    private readonly clock: () => number = Date.now,
    /** When set (NEWSLETTER_PROVIDER=brevo), new signups get an outbox row in the same transaction. */
    private readonly newsletter: NewsletterSync | null = null,
  ) {}

  /**
   * Idempotent: a repeated address returns the same success response and leaves the
   * original record (and its consent) untouched, so the response never reveals
   * whether an address was already registered and unverified submissions cannot
   * alter someone else's entry.
   */
  submit(body: unknown): WaitlistResult {
    const parsed = WaitlistRequestSchema.safeParse(body);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const field = issue?.path[0]?.toString();
      if (field === "consentUpdates") {
        return { ok: false, status: 400, field, error: "Please tick the box to confirm that we may email you updates about James." };
      }
      if (field === "email") return { ok: false, status: 400, field, error: "Please enter a valid email address." };
      return { ok: false, status: 400, field, error: "Please check the form and try again." };
    }
    const r = parsed.data;
    if (r.website) return { ok: false, status: 400, error: "The submission could not be accepted." };
    if (!isValidEmail(r.email)) return { ok: false, status: 400, field: "email", error: "Please enter a valid email address." };
    if (r.consentVersion !== WAITLIST_CONSENT_VERSION) {
      return { ok: false, status: 400, error: "The signup form has been updated. Please reload the page and try again." };
    }
    const now = new Date(this.clock()).toISOString();
    const insert = this.db
      .prepare(
        `INSERT INTO waitlist (email, created_at, consent_updates, consent_version, consent_at, pilot_interest, name, boat_type, equipment, source)
         VALUES (@email, @now, 1, @version, @now, @pilot, @name, @boat, @equipment, @source)
         ON CONFLICT(email) DO NOTHING`,
      );
    const values = {
      email: normalizeEmail(r.email),
      now,
      version: WAITLIST_CONSENT_VERSION,
      pilot: r.pilotInterest ? 1 : 0,
      name: clean(r.name, 80),
      boat: clean(r.boatType, 80),
      equipment: clean(r.equipment, 300),
      source: cleanSource(r.source),
    };
    // The signup and its provider outbox row are committed together, so a provider outage or
    // crash can never lose a signup. Duplicates insert nothing and enqueue nothing (no second
    // confirmation e-mail), and the response is identical either way.
    const inserted = this.db.transaction(() => {
      const info = insert.run(values);
      if (info.changes === 1 && this.newsletter?.enqueuesSignups) this.newsletter.enqueue(Number(info.lastInsertRowid), "signup");
      return info.changes === 1;
    })();
    if (inserted) this.newsletter?.kick();
    return { ok: true };
  }

  all(): WaitlistRow[] {
    return this.db.prepare("SELECT email, created_at, consent_updates, consent_version, consent_at, pilot_interest, name, boat_type, equipment, source FROM waitlist ORDER BY id").all() as WaitlistRow[];
  }

  count(): number {
    return (this.db.prepare("SELECT COUNT(*) AS n FROM waitlist").get() as { n: number }).n;
  }

  /** Provider sync state for an address (operator erasure: tells whether Brevo also holds it). */
  providerStateFor(email: string): string | null {
    const row = this.db
      .prepare("SELECT s.state FROM newsletter_sync s JOIN waitlist w ON w.id = s.waitlist_id WHERE w.email = ?")
      .get(normalizeEmail(email)) as { state: string } | undefined;
    return row?.state ?? null;
  }

  deleteByEmail(email: string): boolean {
    return this.db.prepare("DELETE FROM waitlist WHERE email = ?").run(normalizeEmail(email)).changes > 0;
  }

  toCsv(): string {
    const cols: (keyof WaitlistRow)[] = [
      "email",
      "created_at",
      "consent_updates",
      "consent_version",
      "consent_at",
      "pilot_interest",
      "name",
      "boat_type",
      "equipment",
      "source",
    ];
    const esc = (v: string | number) => {
      let s = String(v);
      // Neutralise spreadsheet formula injection.
      if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    return [cols.join(","), ...this.all().map((r) => cols.map((c) => esc(r[c])).join(","))].join("\n") + "\n";
  }
}
