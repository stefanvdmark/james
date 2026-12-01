import path from "node:path";
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import Database from "better-sqlite3";
import { WAITLIST_CONSENT_VERSION } from "@james/shared";
import { buildApp, type JamesApp } from "../src/app.js";
import { openDatabase, SchemaTooNewError } from "../src/db/database.js";
import { ROOT, json, testConfig, tmpDir } from "./helpers.js";

const apps: JamesApp[] = [];
afterEach(async () => {
  while (apps.length) await apps.pop()!.close();
});

async function start(dataDir: string, env: Record<string, string> = {}) {
  const config = testConfig({ JAMES_DATA_DIR: dataDir, ...env });
  const db = openDatabase(config.dataDir);
  const james = await buildApp({ config, db, startBackground: false, provider: null });
  apps.push(james);
  return { james, db };
}

const valid = (over: Record<string, unknown> = {}) => ({
  email: "  Skipper@Example.COM ",
  consentUpdates: true,
  consentVersion: WAITLIST_CONSENT_VERSION,
  pilotInterest: true,
  boatType: "38 ft sloop",
  ...over,
});

describe("waiting list", () => {
  it("persists a valid signup across restarts with normalised email and consent metadata", async () => {
    const dir = tmpDir();
    const { james, db } = await start(dir);
    const res = await james.app.inject({ method: "POST", url: "/api/v1/waitlist", headers: { ...json, referer: "https://sailing-forum.example/thread/1" }, payload: valid() });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true });
    await apps.pop()!.close();
    db.close();

    const reopened = openDatabase(dir);
    const rows = reopened.prepare("SELECT * FROM waitlist").all() as Record<string, unknown>[];
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      email: "skipper@example.com",
      consent_updates: 1,
      consent_version: WAITLIST_CONSENT_VERSION,
      pilot_interest: 1,
      boat_type: "38 ft sloop",
      source: "sailing-forum.example",
    });
    expect(Date.parse(rows[0]!.consent_at as string)).not.toBeNaN();
    reopened.close();
  });

  it("is idempotent and does not reveal existing addresses", async () => {
    const { james, db } = await start(tmpDir());
    const first = await james.app.inject({ method: "POST", url: "/api/v1/waitlist", headers: json, payload: valid({ pilotInterest: true }) });
    const second = await james.app.inject({
      method: "POST",
      url: "/api/v1/waitlist",
      headers: json,
      payload: valid({ email: "skipper@example.com", pilotInterest: false, boatType: "changed" }),
    });
    expect(second.statusCode).toBe(first.statusCode);
    expect(second.body).toBe(first.body);
    const rows = db.prepare("SELECT pilot_interest, boat_type FROM waitlist").all();
    expect(rows).toEqual([{ pilot_interest: 1, boat_type: "38 ft sloop" }]);
  });

  it("rejects invalid input, missing consent, oversize fields, honeypot and cross-origin posts", async () => {
    const { james, db } = await start(tmpDir(), { JAMES_WAITLIST_IP_LIMIT: "50" });
    const post = (payload: unknown, headers: Record<string, string> = json) => james.app.inject({ method: "POST", url: "/api/v1/waitlist", headers, payload: payload as object });
    expect((await post(valid({ email: "not-an-email" }))).json()).toMatchObject({ field: "email" });
    expect((await post(valid({ consentUpdates: false }))).json()).toMatchObject({ field: "consentUpdates" });
    expect((await post(valid({ email: "a@b.co", equipment: "x".repeat(301) }))).statusCode).toBe(400);
    expect((await post(valid({ email: "a@b.co", consentVersion: "old" }))).statusCode).toBe(400);
    expect((await post(valid({ email: "bot@spam.example", website: "http://spam" }))).statusCode).toBe(400);
    expect((await post(valid(), { "content-type": "application/json", origin: "https://evil.example" })).statusCode).toBe(403);
    const huge = await james.app.inject({ method: "POST", url: "/api/v1/waitlist", headers: json, payload: JSON.stringify(valid({ name: "x".repeat(20_000) })) });
    expect(huge.statusCode).toBe(413);
    expect((db.prepare("SELECT COUNT(*) AS n FROM waitlist").get() as { n: number }).n).toBe(0);
  });

  it("rate-limits signups per IP", async () => {
    const { james } = await start(tmpDir(), { JAMES_WAITLIST_IP_LIMIT: "3" });
    const codes: number[] = [];
    for (let i = 0; i < 5; i++) {
      codes.push((await james.app.inject({ method: "POST", url: "/api/v1/waitlist", headers: json, payload: valid({ email: `p${i}@example.com` }) })).statusCode);
    }
    expect(codes).toEqual([200, 200, 200, 429, 429]);
  });

  it("is not exposed in onboard mode and has no public export endpoint", async () => {
    const { james } = await start(tmpDir());
    for (const url of ["/api/v1/waitlist", "/api/v1/waitlist/export", "/api/v1/admin/waitlist"]) {
      expect((await james.app.inject({ url })).statusCode).toBe(404);
    }
  });

  it("operator CLI exports CSV (formula-safe) and deletes by email", async () => {
    const dir = tmpDir();
    const { james, db } = await start(dir);
    await james.app.inject({ method: "POST", url: "/api/v1/waitlist", headers: json, payload: valid() });
    await james.app.inject({ method: "POST", url: "/api/v1/waitlist", headers: json, payload: valid({ email: "two@example.com", name: "=HYPERLINK(1)" }) });
    await apps.pop()!.close();
    db.close();

    const cli = path.join(ROOT, "apps/core/src/cli.ts");
    const run = (...args: string[]) =>
      execFileSync(process.execPath, ["--import", "tsx", cli, ...args], {
        cwd: path.join(ROOT, "apps/core"),
        env: { ...process.env, JAMES_DATA_DIR: dir, JAMES_FIXTURES_DIR: path.join(ROOT, "fixtures") },
        encoding: "utf8",
      });
    const out = path.join(dir, "export.csv");
    run("waitlist-export", "--out", out);
    const csv = fs.readFileSync(out, "utf8");
    expect(csv.split("\n")[0]).toBe("email,created_at,consent_updates,consent_version,consent_at,pilot_interest,name,boat_type,equipment,source");
    expect(csv).toContain("skipper@example.com");
    expect(csv).toContain("'=HYPERLINK(1)");
    expect((fs.statSync(out).mode & 0o777).toString(8)).toBe("600");
    expect(run("waitlist-delete", "SKIPPER@example.com")).toContain("Deleted 1");
    expect(run("waitlist-count").trim()).toBe("1");

    // Online backup produces a restorable database.
    const backup = path.join(dir, "backups", "copy.sqlite");
    expect(run("backup", backup)).toContain("Backup written");
    const restored = new Database(backup, { readonly: true });
    expect((restored.prepare("SELECT COUNT(*) AS n FROM waitlist").get() as { n: number }).n).toBe(1);
    restored.close();
  });
});

describe("database migrations", () => {
  it("refuses to open a database written by a newer schema", () => {
    const dir = tmpDir();
    openDatabase(dir).close();
    const raw = new Database(path.join(dir, "james.sqlite"));
    raw.prepare("INSERT INTO schema_migrations (version, name, applied_at) VALUES (99, 'future', 'x')").run();
    raw.close();
    expect(() => openDatabase(dir)).toThrow(SchemaTooNewError);
  });
});
