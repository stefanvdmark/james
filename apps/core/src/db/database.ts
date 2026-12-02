import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";

export type Db = Database.Database;

/**
 * Ordered, append-only schema migrations. Never edit a released migration;
 * add a new one. `SCHEMA_VERSION` is the highest version this release knows.
 * A release refuses to start on a database written by a newer schema, so a
 * rollback across a schema change requires restoring the pre-upgrade backup.
 */
const MIGRATIONS: { version: number; name: string; sql: string }[] = [
  {
    version: 1,
    name: "initial",
    sql: `
      CREATE TABLE waitlist (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        email TEXT NOT NULL UNIQUE,
        created_at TEXT NOT NULL,
        consent_updates INTEGER NOT NULL CHECK (consent_updates IN (0, 1)),
        consent_version TEXT NOT NULL,
        consent_at TEXT NOT NULL,
        pilot_interest INTEGER NOT NULL CHECK (pilot_interest IN (0, 1)),
        name TEXT NOT NULL DEFAULT '',
        boat_type TEXT NOT NULL DEFAULT '',
        equipment TEXT NOT NULL DEFAULT '',
        source TEXT NOT NULL DEFAULT ''
      );

      CREATE TABLE ai_usage (
        day TEXT PRIMARY KEY,
        requests INTEGER NOT NULL DEFAULT 0,
        failures INTEGER NOT NULL DEFAULT 0,
        input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE auth_sessions (
        token_hash TEXT PRIMARY KEY,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        last_seen_at TEXT NOT NULL
      );

      CREATE TABLE onboard_events (
        id TEXT PRIMARY KEY,
        ts TEXT NOT NULL,
        body TEXT NOT NULL
      );
      CREATE INDEX onboard_events_ts ON onboard_events (ts);
    `,
  },
  {
    // Additive only: existing waiting-list rows are untouched. Nothing is enqueued here —
    // existing signups reach a provider only through the explicit `newsletter-backfill` command.
    version: 2,
    name: "newsletter_outbox",
    sql: `
      CREATE TABLE newsletter_sync (
        waitlist_id INTEGER PRIMARY KEY REFERENCES waitlist(id) ON DELETE CASCADE,
        provider TEXT NOT NULL CHECK (provider IN ('brevo')),
        list_id INTEGER,
        opt_in_mode TEXT NOT NULL CHECK (opt_in_mode IN ('double', 'single')),
        origin TEXT NOT NULL CHECK (origin IN ('signup', 'backfill')),
        state TEXT NOT NULL CHECK (state IN (
          'queued', 'sending', 'accepted', 'already_subscribed', 'confirmation_pending',
          'confirmed', 'suppressed', 'uncertain', 'failed'
        )),
        attempts INTEGER NOT NULL DEFAULT 0,
        next_attempt_at TEXT,
        last_attempt_at TEXT,
        last_error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX newsletter_sync_due ON newsletter_sync (state, next_attempt_at);

      -- One row per provider call. No e-mail addresses or request bodies.
      CREATE TABLE newsletter_attempts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        waitlist_id INTEGER REFERENCES waitlist(id) ON DELETE CASCADE,
        at TEXT NOT NULL,
        operation TEXT NOT NULL,
        outcome TEXT NOT NULL,
        http_status INTEGER,
        error_code TEXT
      );
      CREATE INDEX newsletter_attempts_at ON newsletter_attempts (at);

      CREATE TABLE newsletter_backfill_runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at TEXT NOT NULL,
        dry_run INTEGER NOT NULL CHECK (dry_run IN (0, 1)),
        consent_versions TEXT NOT NULL,
        eligible INTEGER NOT NULL,
        queued INTEGER NOT NULL,
        excluded INTEGER NOT NULL
      );
    `,
  },
];

export const SCHEMA_VERSION = MIGRATIONS[MIGRATIONS.length - 1]!.version;

export class SchemaTooNewError extends Error {}

export function openDatabase(dataDir: string, file = "james.sqlite"): Db {
  fs.mkdirSync(dataDir, { recursive: true });
  const db = new Database(path.join(dataDir, file));
  db.pragma("journal_mode = WAL");
  db.pragma("synchronous = NORMAL");
  db.pragma("foreign_keys = ON");
  db.pragma("busy_timeout = 5000");
  migrate(db);
  return db;
}

export function openMemoryDatabase(): Db {
  const db = new Database(":memory:");
  migrate(db);
  return db;
}

function migrate(db: Db): void {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    applied_at TEXT NOT NULL
  )`);
  const row = db.prepare("SELECT MAX(version) AS v FROM schema_migrations").get() as { v: number | null };
  const current = row.v ?? 0;
  if (current > SCHEMA_VERSION) {
    throw new SchemaTooNewError(
      `Database schema version ${current} is newer than this release supports (${SCHEMA_VERSION}). ` +
        "Restore the backup taken before the upgrade, or run the newer release.",
    );
  }
  for (const m of MIGRATIONS) {
    if (m.version <= current) continue;
    db.transaction(() => {
      db.exec(m.sql);
      db.prepare("INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)").run(
        m.version,
        m.name,
        new Date().toISOString(),
      );
    })();
  }
}

export function schemaVersion(db: Db): number {
  const row = db.prepare("SELECT MAX(version) AS v FROM schema_migrations").get() as { v: number | null };
  return row.v ?? 0;
}
