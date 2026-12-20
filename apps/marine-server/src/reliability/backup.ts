import fs from "node:fs";
import path from "node:path";
import type { BackupResult, BackupStatus } from "@james/marine";
import type { Config } from "@james/marine/schema";

type BackupConfig = Config["backup"];

const iso = (v: unknown): string | null => {
  if (typeof v !== "string" && typeof v !== "number") return null;
  const t = typeof v === "number" ? (v < 1e12 ? v * 1000 : v) : Date.parse(v);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
};

/**
 * Backup status, read-only. James never starts, changes or deletes backups; it
 * reads what the existing backup job leaves behind:
 *
 *   statusFile  a small JSON file the backup job writes when it finishes:
 *               { "lastAttemptAt": ISO, "lastSuccessAt": ISO, "result": "success"|"failure"|"running",
 *                 "remoteVerifiedAt": ISO (optional), "message": "…" (optional) }
 *   directory   otherwise, the newest file in a backup directory (optionally matching
 *               `pattern`) is taken as the last successful backup.
 */
export function readBackupStatus(cfg: BackupConfig, now: number): BackupStatus {
  const base: BackupStatus = {
    configured: cfg.enabled && Boolean(cfg.statusFile || cfg.directory),
    level: "unknown",
    source: null,
    lastSuccessAt: null,
    lastAttemptAt: null,
    lastResult: "unknown",
    ageSec: null,
    remoteVerifiedAt: null,
    overdue: false,
    maxAgeHours: cfg.maxAgeHours,
    detail: null,
  };
  if (!base.configured) return { ...base, detail: "No backup status source configured (backup.statusFile or backup.directory)." };

  if (cfg.statusFile) {
    base.source = "status-file";
    let raw: unknown;
    try {
      raw = JSON.parse(fs.readFileSync(cfg.statusFile, "utf8"));
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      return { ...base, detail: code === "ENOENT" ? `Status file not found: ${cfg.statusFile}` : code === "EACCES" ? `No permission to read ${cfg.statusFile}` : "Status file is not valid JSON." };
    }
    const s = (raw ?? {}) as Record<string, unknown>;
    base.lastSuccessAt = iso(s.lastSuccessAt);
    base.lastAttemptAt = iso(s.lastAttemptAt) ?? base.lastSuccessAt;
    base.remoteVerifiedAt = iso(s.remoteVerifiedAt);
    const r = String(s.result ?? "").toLowerCase();
    base.lastResult = (["success", "failure", "running"].includes(r) ? r : "unknown") as BackupResult;
    base.detail = typeof s.message === "string" ? s.message.slice(0, 200) : null;
  } else if (cfg.directory) {
    base.source = "directory";
    let re: RegExp | null;
    try {
      re = cfg.pattern ? new RegExp(cfg.pattern) : null;
    } catch {
      return { ...base, detail: "backup.pattern is not a valid regular expression." };
    }
    let newest = 0;
    let newestName: string | null = null;
    try {
      for (const e of fs.readdirSync(cfg.directory, { withFileTypes: true })) {
        if (!e.isFile() || (re && !re.test(e.name))) continue;
        const m = fs.statSync(path.join(cfg.directory, e.name)).mtimeMs;
        if (m > newest) {
          newest = m;
          newestName = e.name;
        }
      }
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      return { ...base, detail: code === "ENOENT" ? `Backup directory not found: ${cfg.directory}` : `Cannot read ${cfg.directory} (${code ?? "error"})` };
    }
    if (!newestName) return { ...base, level: "unhealthy", detail: "No backup files found." };
    base.lastSuccessAt = new Date(newest).toISOString();
    base.lastAttemptAt = base.lastSuccessAt;
    base.lastResult = "success";
    base.detail = `Newest file: ${newestName}`;
  }

  base.ageSec = base.lastSuccessAt ? Math.max(0, Math.round((now - Date.parse(base.lastSuccessAt)) / 1000)) : null;
  base.overdue = base.ageSec === null || base.ageSec > cfg.maxAgeHours * 3600;
  if (base.lastResult === "failure") base.level = "unhealthy";
  else if (base.ageSec === null) base.level = "unhealthy";
  else if (base.ageSec > cfg.maxAgeHours * 3600 * 2) base.level = "unhealthy";
  else if (base.overdue) base.level = "degraded";
  else base.level = "healthy";
  return base;
}
