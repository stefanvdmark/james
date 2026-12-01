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
