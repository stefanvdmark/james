import { EMAIL_SERVICE_DISCLOSED_CONSENT_VERSIONS } from "@james/shared";
import type { Db } from "../db/database.js";
import { BrevoClient, BrevoError, type Attributes } from "./brevo.js";
import type { BrevoSettings, NewsletterConfig, OptInMode } from "./config.js";

/**
 * Durable outbox between the local waiting list and Brevo.
 *
 *   signup ──(same transaction)──▶ newsletter_sync: queued
 *   worker: queued ─claim─▶ sending ─▶ accepted | already_subscribed | confirmation_pending
 *                                     | suppressed | failed | uncertain | queued (retry later)
 *   newsletter-refresh: confirmation_pending ─▶ confirmed   (only when Brevo shows the contact on the list)
 *
 * Every attempt starts with a read (GET contact), so a retry after an earlier success is a
 * no-op, existing contacts keep their other lists/attributes, and blocklisted or
 * list-unsubscribed contacts are never touched ("suppressed"). A double opt-in request whose
 * outcome is unknown (timeout, 5xx, dropped connection) becomes `uncertain` and is NOT resent
 * automatically — resending could e-mail the person twice. The operator decides.
 */

export type SyncState =
  | "queued"
  | "sending"
  | "accepted"
  | "already_subscribed"
  | "confirmation_pending"
  | "confirmed"
  | "suppressed"
  | "uncertain"
  | "failed";

export const SYNC_STATES: SyncState[] = [
  "queued",
  "sending",
  "accepted",
  "already_subscribed",
  "confirmation_pending",
  "confirmed",
  "suppressed",
  "uncertain",
  "failed",
];

interface Row {
  waitlist_id: number;
  list_id: number | null;
  opt_in_mode: OptInMode;
  attempts: number;
  email: string;
  name: string;
  pilot_interest: number;
  boat_type: string;
  equipment: string;
  source: string;
  consent_version: string;
  created_at: string;
}

export interface SyncLogger {
  info(obj: object, msg: string): void;
  warn(obj: object, msg: string): void;
  error(obj: object, msg: string): void;
}

const silent: SyncLogger = { info() {}, warn() {}, error() {} };

export interface SyncOptions {
  clock?: () => number;
  fetchFn?: typeof fetch;
  log?: SyncLogger;
  /** Worker poll interval. */
  pollMs?: number;
  /** First retry delay; doubles per attempt (with ±20% jitter), capped at maxBackoffMs. */
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  /** Deterministic jitter in tests. */
  random?: () => number;
}

export interface StatusReport {
  provider: NewsletterConfig["provider"];
  mode: OptInMode | null;
  listId: number | null;
  ready: boolean;
  problems: string[];
  counts: Record<SyncState, number>;
  /** Queued rows the worker will not send now: configuration incomplete, or queued for a different list/opt-in mode. */
  held: number;
  oldestQueuedAt: string | null;
  pausedUntil: string | null;
  attemptsLast24h: Record<string, number>;
  localSignups: number;
  /** Local signups without any sync row (e.g. before Brevo was enabled). */
  notQueued: number;
}

export class NewsletterSync {
  private readonly clock: () => number;
  private readonly client: BrevoClient | null;
  private readonly log: SyncLogger;
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;
  private pausedUntil = 0;

  constructor(
    private readonly db: Db,
    private readonly cfg: NewsletterConfig,
    private readonly opts: SyncOptions = {},
  ) {
    this.clock = opts.clock ?? Date.now;
    this.log = opts.log ?? silent;
    this.client = cfg.brevo ? new BrevoClient(cfg.brevo, opts.fetchFn, this.clock) : null;
  }

  private get settings(): BrevoSettings | null {
    return this.cfg.brevo;
  }

  private iso(ms = this.clock()): string {
    return new Date(ms).toISOString();
  }

  // -------------------------------------------------------------------------
  // Enqueue (called inside the signup transaction)
  // -------------------------------------------------------------------------

  /** True when new signups should get an outbox row. Brevo requested — even if not yet fully configured (held until fixed). */
  get enqueuesSignups(): boolean {
    return this.cfg.provider === "brevo" && this.cfg.mode !== null;
  }

  enqueue(waitlistId: number, origin: "signup" | "backfill"): void {
    if (!this.enqueuesSignups) return;
    const now = this.iso();
    this.db
      .prepare(
        `INSERT INTO newsletter_sync (waitlist_id, provider, list_id, opt_in_mode, origin, state, attempts, next_attempt_at, created_at, updated_at)
         VALUES (?, 'brevo', ?, ?, ?, 'queued', 0, ?, ?, ?)
         ON CONFLICT(waitlist_id) DO NOTHING`,
      )
      .run(waitlistId, this.settings?.listId ?? null, this.cfg.mode, origin, now, now, now);
  }

  // -------------------------------------------------------------------------
  // Worker
  // -------------------------------------------------------------------------

  /** Rows interrupted mid-request by a crash/restart. */
  recoverInFlight(): { requeued: number; uncertain: number } {
    const now = this.iso();
    // Single opt-in is safe to retry (lookup first). A double opt-in may already have e-mailed the person.
    const requeued = this.db
      .prepare("UPDATE newsletter_sync SET state='queued', next_attempt_at=?, updated_at=? WHERE state='sending' AND opt_in_mode='single'")
      .run(now, now).changes;
    const uncertain = this.db
      .prepare("UPDATE newsletter_sync SET state='uncertain', last_error='interrupted', updated_at=? WHERE state='sending' AND opt_in_mode='double'")
      .run(now).changes;
    return { requeued, uncertain };
  }

  start(): void {
    if (!this.client || this.timer) return;
    const r = this.recoverInFlight();
    if (r.requeued || r.uncertain) this.log.warn(r, "Newsletter sync: recovered requests interrupted by a restart");
    this.timer = setInterval(() => this.kick(), this.opts.pollMs ?? 15_000);
    this.timer.unref();
    this.kick();
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.running;
  }

  /** Process due rows soon (after a signup); never runs two batches at once. */
  kick(): void {
    if (!this.client || this.running) return;
    this.running = this.processDue()
      .catch((err) => this.log.error({ err: (err as Error).message }, "Newsletter sync batch failed"))
      .then(() => undefined)
      .finally(() => {
        this.running = null;
      });
  }

  async processDue(limit = 20): Promise<number> {
    const s = this.settings;
    if (!s || !this.client) return 0;
    if (this.clock() < this.pausedUntil) return 0;
    const due = this.db
      .prepare(
        `SELECT waitlist_id FROM newsletter_sync
         WHERE state='queued' AND provider='brevo' AND opt_in_mode=? AND (list_id IS NULL OR list_id=?)
           AND (next_attempt_at IS NULL OR next_attempt_at <= ?)
         ORDER BY next_attempt_at, waitlist_id LIMIT ?`,
      )
      .all(s.mode, s.listId, this.iso(), limit) as { waitlist_id: number }[];
    let n = 0;
    for (const { waitlist_id } of due) {
      if (this.clock() < this.pausedUntil) break;
      if (await this.processOne(waitlist_id)) n++;
    }
    return n;
  }

  /** Atomically claim a queued row (safe even if a second process runs the worker). */
  private claim(id: number, listId: number): Row | null {
    return this.db.transaction(() => {
      const ok = this.db
        .prepare("UPDATE newsletter_sync SET state='sending', list_id=?, last_attempt_at=?, updated_at=? WHERE waitlist_id=? AND state='queued'")
        .run(listId, this.iso(), this.iso(), id).changes;
      if (!ok) return null;
      return this.db
        .prepare(
          `SELECT s.waitlist_id, s.list_id, s.opt_in_mode, s.attempts, w.email, w.name, w.pilot_interest, w.boat_type, w.equipment, w.source, w.consent_version, w.created_at
           FROM newsletter_sync s JOIN waitlist w ON w.id = s.waitlist_id WHERE s.waitlist_id=?`,
        )
        .get(id) as Row;
    })();
  }

  private attributes(r: Row): Attributes {
    const map = this.settings!.attributeMap;
    const values: Record<string, string | boolean> = {
      firstName: r.name,
      pilotInterest: r.pilot_interest === 1,
      boatType: r.boat_type,
      equipment: r.equipment,
      source: r.source,
      consentVersion: r.consent_version,
      signupDate: r.created_at.slice(0, 10),
    };
    const out: Attributes = {};
    for (const [field, attr] of Object.entries(map)) {
      const v = values[field];
      if (attr && v !== undefined && v !== "") out[attr] = v;
    }
    return out;
  }

  private record(id: number, operation: string, outcome: string, err?: BrevoError): void {
    this.db
      .prepare("INSERT INTO newsletter_attempts (waitlist_id, at, operation, outcome, http_status, error_code) VALUES (?, ?, ?, ?, ?, ?)")
      .run(id, this.iso(), operation, outcome, err?.status ?? null, err?.code ?? null);
  }

  private finish(id: number, state: SyncState, extra: { attempts?: number; error?: string | null; nextAt?: number | null } = {}): void {
    this.db
      .prepare("UPDATE newsletter_sync SET state=?, attempts=COALESCE(?, attempts), last_error=?, next_attempt_at=?, updated_at=? WHERE waitlist_id=?")
      .run(state, extra.attempts ?? null, extra.error ?? null, extra.nextAt ? this.iso(extra.nextAt) : null, this.iso(), id);
  }

  private backoff(attempt: number, retryAfterMs: number | null): number {
    const base = this.opts.baseBackoffMs ?? 60_000;
    const max = this.opts.maxBackoffMs ?? 6 * 3600_000;
    const jitter = 0.8 + (this.opts.random ?? Math.random)() * 0.4;
    const delay = Math.min(max, base * 2 ** Math.max(0, attempt - 1)) * jitter;
    return Math.max(delay, retryAfterMs ?? 0);
  }

  /** Returns true when the row reached a settled state in this call. */
  async processOne(id: number): Promise<boolean> {
    const s = this.settings;
    if (!s || !this.client) return false;
    const row = this.claim(id, s.listId);
    if (!row) return false;
    const attempt = row.attempts + 1;
    let op = "lookup";
    try {
      const contact = await this.client.lookup(row.email);
      this.record(id, op, contact.exists ? "found" : "not_found");
      if (contact.exists) {
        if (contact.listIds.includes(s.listId)) {
          this.finish(id, "already_subscribed", { attempts: attempt });
          return true;
        }
        if (contact.blacklisted || contact.unsubscribedListIds.includes(s.listId)) {
          // Never lift a blocklist or resubscribe someone who left this list.
          this.finish(id, "suppressed", { attempts: attempt, error: contact.blacklisted ? "blocklisted" : "unsubscribed_from_list" });
          return true;
        }
      }
      const attrs = this.attributes(row);
      if (s.mode === "double") {
        op = "double_opt_in";
        await this.client.requestDoubleOptIn(row.email, s.listId, attrs);
        this.record(id, op, "accepted");
        this.finish(id, "confirmation_pending", { attempts: attempt });
      } else if (contact.exists) {
        op = "add_to_list";
        await this.client.addToList(row.email, s.listId, attrs);
        this.record(id, op, "accepted");
        this.finish(id, "accepted", { attempts: attempt });
      } else {
        op = "create";
        await this.client.createContact(row.email, s.listId, attrs);
        this.record(id, op, "accepted");
        this.finish(id, "accepted", { attempts: attempt });
      }
      return true;
    } catch (err) {
      if (!(err instanceof BrevoError)) {
        this.finish(id, "queued", { attempts: attempt, error: "internal_error", nextAt: this.clock() + this.backoff(attempt, null) });
        throw err;
      }
      this.record(id, op, err.kind, err);
      return this.handleError(id, row, attempt, op, err);
    }
  }

  private handleError(id: number, row: Row, attempt: number, op: string, err: BrevoError): boolean {
    const s = this.settings!;
    const code = `${op}:${err.kind}${err.status ? `_${err.status}` : ""}${err.code ? `:${err.code}` : ""}`;
    if (err.kind === "auth") {
      // Configuration problem, not this contact's: keep it queued, pause everything, don't burn attempts.
      this.pausedUntil = this.clock() + 30 * 60_000;
      this.finish(id, "queued", { error: code, nextAt: this.pausedUntil });
      this.log.error({ status: err.status }, "Newsletter sync: Brevo rejected the API key; paused for 30 minutes. Check BREVO_API_KEY and restart.");
      return false;
    }
    const writeOp = op !== "lookup";
    if (writeOp && err.ambiguous && row.opt_in_mode === "double") {
      this.finish(id, "uncertain", { attempts: attempt, error: code });
      this.log.warn({ waitlistId: id, error: code }, "Newsletter sync: double opt-in outcome unknown; not resent automatically");
      return true;
    }
    const raceRetry = err.kind === "client" && (err.code === "duplicate_parameter" || err.status === 404);
    if (err.kind === "client" && !raceRetry) {
      this.finish(id, "failed", { attempts: attempt, error: code });
      this.log.warn({ waitlistId: id, error: code }, "Newsletter sync: Brevo rejected the request; needs operator attention");
      return true;
    }
    if (attempt >= s.maxAttempts) {
      this.finish(id, "failed", { attempts: attempt, error: `attempts_exhausted:${code}` });
      this.log.warn({ waitlistId: id, error: code }, "Newsletter sync: giving up after the maximum number of attempts");
      return true;
    }
    if (err.kind === "rate_limited") this.pausedUntil = Math.max(this.pausedUntil, this.clock() + (err.retryAfterMs ?? 0));
    this.finish(id, "queued", { attempts: attempt, error: code, nextAt: this.clock() + this.backoff(attempt, err.retryAfterMs) });
    return false;
  }

  // -------------------------------------------------------------------------
  // Operator operations (CLI)
  // -------------------------------------------------------------------------

  /**
   * Re-check pending double opt-ins. Brevo adds a contact to the list only after the person
   * confirmed, so "on the list" is the authoritative signal — not the redirect page.
   */
  async refreshPending(limit = 200): Promise<{ checked: number; confirmed: number; stillPending: number; errors: number }> {
    const s = this.settings;
    if (!s || !this.client) throw new Error("Brevo is not configured.");
    const rows = this.db
      .prepare(
        `SELECT s.waitlist_id, w.email, s.list_id FROM newsletter_sync s JOIN waitlist w ON w.id=s.waitlist_id
         WHERE s.state='confirmation_pending' ORDER BY s.updated_at LIMIT ?`,
      )
      .all(limit) as { waitlist_id: number; email: string; list_id: number }[];
    const out = { checked: 0, confirmed: 0, stillPending: 0, errors: 0 };
    for (const r of rows) {
      out.checked++;
      try {
        const c = await this.client.lookup(r.email);
        this.record(r.waitlist_id, "refresh", c.exists ? "found" : "not_found");
        if (c.exists && c.listIds.includes(r.list_id)) {
          this.finish(r.waitlist_id, "confirmed");
          out.confirmed++;
        } else out.stillPending++;
      } catch (err) {
        out.errors++;
        if (err instanceof BrevoError) {
          this.record(r.waitlist_id, "refresh", err.kind, err);
          if (err.kind === "auth" || err.kind === "rate_limited") break;
        } else throw err;
      }
    }
    return out;
  }

  /** Put failed (and, only when asked, uncertain) rows back in the queue. */
  requeue(states: ("failed" | "uncertain")[]): number {
    if (states.length === 0) return 0;
    const now = this.iso();
    return this.db
      .prepare(
        `UPDATE newsletter_sync SET state='queued', attempts=0, next_attempt_at=?, last_error=NULL, updated_at=?
         WHERE state IN (${states.map(() => "?").join(",")})`,
      )
      .run(now, now, ...states).changes;
  }

  /**
   * Explicit, dry-run-first migration of existing local signups into the outbox. Only rows
   * with update consent and a consent version that disclosed the e-mail service; never
   * rows that already have a sync record. Records every run.
   */
  backfill(opts: { apply: boolean; consentVersions?: readonly string[]; limit?: number }): {
    eligible: number;
    queued: number;
    alreadyTracked: number;
    excludedByConsentVersion: Record<string, number>;
    consentVersions: string[];
  } {
    const versions = [...(opts.consentVersions?.length ? opts.consentVersions : EMAIL_SERVICE_DISCLOSED_CONSENT_VERSIONS)];
    if (opts.apply && !this.enqueuesSignups) throw new Error("Set NEWSLETTER_PROVIDER=brevo (with a valid opt-in mode) before applying a backfill.");
    const marks = versions.map(() => "?").join(",");
    const eligibleRows = this.db
      .prepare(
        `SELECT w.id FROM waitlist w LEFT JOIN newsletter_sync s ON s.waitlist_id = w.id
         WHERE w.consent_updates = 1 AND w.consent_version IN (${marks}) AND s.waitlist_id IS NULL
         ORDER BY w.id ${opts.limit ? "LIMIT ?" : ""}`,
      )
      .all(...versions, ...(opts.limit ? [opts.limit] : [])) as { id: number }[];
    const alreadyTracked = (this.db.prepare("SELECT COUNT(*) AS n FROM newsletter_sync").get() as { n: number }).n;
    const excluded = this.db
      .prepare(
        `SELECT w.consent_version AS v, COUNT(*) AS n FROM waitlist w LEFT JOIN newsletter_sync s ON s.waitlist_id = w.id
         WHERE s.waitlist_id IS NULL AND (w.consent_updates <> 1 OR w.consent_version NOT IN (${marks})) GROUP BY w.consent_version`,
      )
      .all(...versions) as { v: string; n: number }[];
    let queued = 0;
    this.db.transaction(() => {
      if (opts.apply) {
        for (const r of eligibleRows) {
          this.enqueue(r.id, "backfill");
          queued++;
        }
      }
      this.db
        .prepare("INSERT INTO newsletter_backfill_runs (at, dry_run, consent_versions, eligible, queued, excluded) VALUES (?, ?, ?, ?, ?, ?)")
        .run(this.iso(), opts.apply ? 0 : 1, versions.join(","), eligibleRows.length, queued, excluded.reduce((a, b) => a + b.n, 0));
    })();
    return {
      eligible: eligibleRows.length,
      queued,
      alreadyTracked,
      excludedByConsentVersion: Object.fromEntries(excluded.map((e) => [e.v, e.n])),
      consentVersions: versions,
    };
  }

  status(): StatusReport {
    const counts = Object.fromEntries(SYNC_STATES.map((s) => [s, 0])) as Record<SyncState, number>;
    for (const r of this.db.prepare("SELECT state, COUNT(*) AS n FROM newsletter_sync GROUP BY state").all() as { state: SyncState; n: number }[]) {
      counts[r.state] = r.n;
    }
    const s = this.settings;
    const held = s
      ? (
          this.db
            .prepare("SELECT COUNT(*) AS n FROM newsletter_sync WHERE state='queued' AND NOT (opt_in_mode=? AND (list_id IS NULL OR list_id=?))")
            .get(s.mode, s.listId) as { n: number }
        ).n
      : counts.queued;
    const oldest = this.db.prepare("SELECT MIN(created_at) AS t FROM newsletter_sync WHERE state='queued'").get() as { t: string | null };
    const since = this.iso(this.clock() - 24 * 3600_000);
    const attempts = Object.fromEntries(
      (this.db.prepare("SELECT outcome, COUNT(*) AS n FROM newsletter_attempts WHERE at >= ? GROUP BY outcome").all(since) as { outcome: string; n: number }[]).map((r) => [
        r.outcome,
        r.n,
      ]),
    );
    const local = (this.db.prepare("SELECT COUNT(*) AS n FROM waitlist").get() as { n: number }).n;
    const notQueued = (
      this.db.prepare("SELECT COUNT(*) AS n FROM waitlist w LEFT JOIN newsletter_sync s ON s.waitlist_id=w.id WHERE s.waitlist_id IS NULL").get() as { n: number }
    ).n;
    return {
      provider: this.cfg.provider,
      mode: this.cfg.mode,
      listId: this.cfg.listId,
      ready: this.cfg.provider === "local" || s !== null,
      problems: this.cfg.problems,
      counts,
      held,
      oldestQueuedAt: oldest.t,
      pausedUntil: this.pausedUntil > this.clock() ? this.iso(this.pausedUntil) : null,
      attemptsLast24h: attempts,
      localSignups: local,
      notQueued,
    };
  }
}
