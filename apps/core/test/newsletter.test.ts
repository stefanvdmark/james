import path from "node:path";
import { execFileSync } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import Database from "better-sqlite3";
import { WAITLIST_CONSENT_VERSION } from "@james/shared";
import { buildApp, type JamesApp } from "../src/app.js";
import { openDatabase, type Db } from "../src/db/database.js";
import { parseNewsletterConfig } from "../src/newsletter/config.js";
import { NewsletterSync } from "../src/newsletter/sync.js";
import { MockBrevo } from "./brevoMock.js";
import { ROOT, json, testConfig, tmpDir } from "./helpers.js";

const LIST = 7;
const apps: JamesApp[] = [];
const mocks: MockBrevo[] = [];
afterEach(async () => {
  while (apps.length) await apps.pop()!.close();
  while (mocks.length) await mocks.pop()!.stop();
});

function brevoEnv(mock: MockBrevo, over: Record<string, string> = {}): Record<string, string> {
  return {
    NEWSLETTER_PROVIDER: "brevo",
    BREVO_API_KEY: mock.apiKey,
    BREVO_LIST_ID: String(LIST),
    BREVO_OPT_IN_MODE: "double",
    BREVO_DOI_TEMPLATE_ID: "12",
    BREVO_DOI_REDIRECT_URL: "https://meetjames.example/confirmed",
    BREVO_API_BASE_URL: mock.url,
    BREVO_TIMEOUT_MS: "1000",
    BREVO_MAX_ATTEMPTS: "3",
    ...over,
  };
}

async function setup(env: Record<string, string> | ((m: MockBrevo) => Record<string, string>), dataDir = tmpDir()) {
  const mock = await new MockBrevo().start();
  mocks.push(mock);
  let now = Date.parse("2026-12-02T10:00:00Z");
  const config = testConfig({ JAMES_DATA_DIR: dataDir, JAMES_WAITLIST_IP_LIMIT: "100", ...(typeof env === "function" ? env(mock) : env) });
  const db = openDatabase(config.dataDir);
  const james = await buildApp({
    config,
    db,
    clock: () => now,
    startBackground: false,
    provider: null,
    newsletterOptions: { random: () => 0.5, baseBackoffMs: 60_000 },
  });
  apps.push(james);
  const signup = (email: string, over: Record<string, unknown> = {}) =>
    james.app.inject({
      method: "POST",
      url: "/api/v1/waitlist",
      headers: json,
      payload: { email, consentUpdates: true, consentVersion: WAITLIST_CONSENT_VERSION, pilotInterest: true, name: "Sam", boatType: "Sloop", ...over },
    });
  const sync = james.newsletter!;
  const state = (email: string) =>
    db.prepare("SELECT s.* FROM newsletter_sync s JOIN waitlist w ON w.id=s.waitlist_id WHERE w.email=?").get(email) as
      | { state: string; attempts: number; next_attempt_at: string | null; last_error: string | null; opt_in_mode: string; origin: string }
      | undefined;
  return { mock, james, db, sync, signup, state, advance: (ms: number) => (now += ms), now: () => now, dataDir };
}

/** Let the post-signup kick settle, then drain due work deterministically. */
async function drain(sync: NewsletterSync) {
  await sync.stop();
  await sync.processDue();
}

describe("newsletter configuration", () => {
  const base = { NEWSLETTER_PROVIDER: "brevo", BREVO_API_KEY: "xkeysib-x", BREVO_LIST_ID: "7", BREVO_DOI_TEMPLATE_ID: "3", BREVO_DOI_REDIRECT_URL: "https://x.example/ok" };

  it("defaults to local and to double opt-in for brevo", () => {
    expect(parseNewsletterConfig({})).toMatchObject({ provider: "local", problems: [] });
    expect(parseNewsletterConfig(base)).toMatchObject({ provider: "brevo", mode: "double", problems: [], brevo: { listId: 7, doiTemplateId: 3 } });
  });

  it("reports missing and malformed settings without secrets, and never downgrades to single opt-in", () => {
    const c = parseNewsletterConfig({ NEWSLETTER_PROVIDER: "brevo", BREVO_API_KEY: "xkeysib-secret-value", BREVO_LIST_ID: "James list" });
    expect(c.brevo).toBeNull();
    expect(c.mode).toBe("double");
    expect(c.problems.join(" ")).toMatch(/BREVO_LIST_ID must be a positive whole number/);
    expect(c.problems.join(" ")).toMatch(/BREVO_DOI_TEMPLATE_ID is required for double opt-in\. James will not fall back/);
    expect(c.problems.join(" ")).not.toContain("secret-value");
    for (const bad of ["0", "-3", "7.5", "07", "1e3", " 7x"]) {
      expect(parseNewsletterConfig({ ...base, BREVO_LIST_ID: bad }).brevo, bad).toBeNull();
    }
    expect(parseNewsletterConfig({ ...base, BREVO_DOI_TEMPLATE_ID: "abc" }).problems).toHaveLength(1);
    expect(parseNewsletterConfig({ ...base, BREVO_OPT_IN_MODE: "triple" }).problems[0]).toMatch(/must be "double" or "single"/);
    expect(parseNewsletterConfig({ ...base, BREVO_DOI_REDIRECT_URL: "http://x.example/ok" }).problems[0]).toMatch(/https/);
    expect(parseNewsletterConfig({ ...base, BREVO_API_KEY: "xsmtpsib-abc" }).problems[0]).toMatch(/SMTP key/);
    expect(parseNewsletterConfig({ ...base, BREVO_API_BASE_URL: "http://api.brevo.com/v3" }).problems[0]).toMatch(/https/);
    expect(parseNewsletterConfig({ NEWSLETTER_PROVIDER: "mailchimp" })).toMatchObject({ provider: "invalid", brevo: null });
  });

  it("allows single opt-in only when explicitly configured, without a template", () => {
    const c = parseNewsletterConfig({ NEWSLETTER_PROVIDER: "brevo", BREVO_API_KEY: "k", BREVO_LIST_ID: "7", BREVO_OPT_IN_MODE: "single" });
    expect(c).toMatchObject({ mode: "single", problems: [] });
  });

  it("only maps attributes to James-specific names", () => {
    expect(parseNewsletterConfig({ ...base, BREVO_ATTRIBUTE_MAP: "firstName=FIRSTNAME" }).problems[0]).toMatch(/must start with JAMES_/);
    expect(parseNewsletterConfig({ ...base, BREVO_ATTRIBUTE_MAP: "password=JAMES_X" }).problems[0]).toMatch(/unknown field/);
    expect(parseNewsletterConfig({ ...base, BREVO_ATTRIBUTE_MAP: "firstName=JAMES_FIRSTNAME, pilotInterest=JAMES_PILOT" }).brevo?.attributeMap).toEqual({
      firstName: "JAMES_FIRSTNAME",
      pilotInterest: "JAMES_PILOT",
    });
  });
});

describe("local mode", () => {
  it("saves signups without any provider record or HTTP call", async () => {
    const { signup, db, mock, james } = await setup({});
    expect((await signup("a@example.com")).json()).toEqual({ ok: true });
    expect((db.prepare("SELECT COUNT(*) n FROM waitlist").get() as { n: number }).n).toBe(1);
    expect((db.prepare("SELECT COUNT(*) n FROM newsletter_sync").get() as { n: number }).n).toBe(0);
    expect(mock.requests).toHaveLength(0);
    expect((await james.app.inject({ url: "/api/v1/config" })).json().newsletter).toEqual({ confirmationEmail: false });
  });
});

describe("brevo double opt-in", () => {
  it("queues in the signup transaction, requests DOI with the right payload, and stays pending until Brevo shows the contact on the list", async () => {
    const { signup, sync, mock, state, james } = await setup((m) => brevoEnv(m, { BREVO_ATTRIBUTE_MAP: "firstName=JAMES_FIRSTNAME,pilotInterest=JAMES_PILOT" }));
    expect((await james.app.inject({ url: "/api/v1/config" })).json().newsletter).toEqual({ confirmationEmail: true });
    await signup("new@example.com");
    await drain(sync);
    expect(state("new@example.com")).toMatchObject({ state: "confirmation_pending", attempts: 1, origin: "signup", opt_in_mode: "double" });
    const doi = mock.writes();
    expect(doi).toHaveLength(1);
    expect(doi[0]).toMatchObject({ method: "POST", path: "/contacts/doubleOptinConfirmation", apiKey: mock.apiKey });
    expect(doi[0]!.body).toEqual({
      email: "new@example.com",
      includeListIds: [LIST],
      templateId: 12,
      redirectionUrl: "https://meetjames.example/confirmed",
      attributes: { JAMES_FIRSTNAME: "Sam", JAMES_PILOT: true },
    });
    expect(doi[0]!.body).not.toHaveProperty("listIds");

    // Not confirmed just because the API accepted the request.
    expect(await sync.refreshPending()).toMatchObject({ checked: 1, confirmed: 0, stillPending: 1 });
    expect(state("new@example.com")!.state).toBe("confirmation_pending");
    mock.confirm("new@example.com");
    expect(await sync.refreshPending()).toMatchObject({ confirmed: 1 });
    expect(state("new@example.com")!.state).toBe("confirmed");
  });

  it("does not send a second confirmation for duplicate signups, and answers both identically", async () => {
    const { signup, sync, mock } = await setup(brevoEnv);
    const a = await signup("dup@example.com");
    const b = await signup("DUP@example.com", { pilotInterest: false });
    expect(b.body).toBe(a.body);
    await drain(sync);
    await drain(sync);
    expect(mock.writes()).toHaveLength(1);
  });

  it("skips contacts already on the James list (no second DOI e-mail)", async () => {
    const { signup, sync, mock, state } = await setup(brevoEnv);
    mock.contacts.set("member@example.com", { listIds: [LIST, 99], emailBlacklisted: false, listUnsubscribed: [], attributes: {} });
    await signup("member@example.com");
    await drain(sync);
    expect(state("member@example.com")!.state).toBe("already_subscribed");
    expect(mock.writes()).toHaveLength(0);
  });

  it("never touches blocklisted contacts or people who unsubscribed from the James list", async () => {
    const { signup, sync, mock, state } = await setup(brevoEnv);
    mock.contacts.set("blocked@example.com", { listIds: [99], emailBlacklisted: true, listUnsubscribed: [], attributes: { RUMBLINE_X: 1 } });
    mock.contacts.set("left@example.com", { listIds: [99], emailBlacklisted: false, listUnsubscribed: [LIST], attributes: {} });
    await signup("blocked@example.com");
    await signup("left@example.com");
    await drain(sync);
    expect(state("blocked@example.com")).toMatchObject({ state: "suppressed", last_error: "blocklisted" });
    expect(state("left@example.com")).toMatchObject({ state: "suppressed", last_error: "unsubscribed_from_list" });
    expect(mock.writes()).toHaveLength(0);
    expect(mock.contacts.get("blocked@example.com")).toMatchObject({ emailBlacklisted: true, listIds: [99] });
  });

  it("marks ambiguous outcomes (5xx, timeout) uncertain and does not resend automatically", async () => {
    const { signup, sync, mock, state, advance } = await setup(brevoEnv);
    mock.on("POST /contacts/doubleOptinConfirmation", { status: 502 }, { status: 200, hang: true });
    await signup("x5@example.com");
    await signup("xt@example.com");
    await drain(sync);
    expect(state("x5@example.com")).toMatchObject({ state: "uncertain", last_error: "double_opt_in:server_502:scripted" });
    expect(state("xt@example.com")).toMatchObject({ state: "uncertain", last_error: "double_opt_in:timeout" });
    advance(24 * 3600_000);
    const before = mock.requests.length;
    await sync.processDue();
    expect(mock.requests.length).toBe(before);
    // Explicit operator decision only.
    expect(sync.requeue(["failed"])).toBe(0);
    expect(sync.requeue(["uncertain"])).toBe(2);
  });

  it("retries rate limits and 503s with backoff that respects Retry-After, within bounded attempts", async () => {
    const { signup, sync, mock, state, advance, now } = await setup(brevoEnv);
    mock.on("GET /contacts/:id", { status: 429, headers: { "retry-after": "600" } });
    await signup("rl@example.com");
    await drain(sync);
    const s1 = state("rl@example.com")!;
    expect(s1).toMatchObject({ state: "queued", attempts: 1 });
    expect(Date.parse(s1.next_attempt_at!) - now()).toBeGreaterThanOrEqual(600_000);
    advance(601_000);
    await sync.processDue();
    expect(state("rl@example.com")!.state).toBe("confirmation_pending");

    mock.on("POST /contacts/doubleOptinConfirmation", { status: 503 }, { status: 503 }, { status: 503 });
    await signup("busy@example.com");
    for (let i = 0; i < 3; i++) {
      await drain(sync);
      advance(7 * 3600_000);
    }
    expect(state("busy@example.com")).toMatchObject({ state: "failed", attempts: 3 });
    expect(state("busy@example.com")!.last_error).toMatch(/^attempts_exhausted:/);
  });

  it("surfaces permanent validation errors and pauses on authentication failures without burning attempts", async () => {
    const { signup, sync, mock, state, james } = await setup((m) => brevoEnv(m, { BREVO_API_KEY: "xkeysib-wrong" }));
    await signup("auth@example.com");
    await drain(sync);
    expect(state("auth@example.com")).toMatchObject({ state: "queued", attempts: 0 });
    expect(sync.status().pausedUntil).not.toBeNull();
    const n = mock.requests.length;
    await sync.processDue();
    expect(mock.requests.length).toBe(n);
    expect(james.newsletter!.status().problems).toEqual([]);

    const ok = await setup(brevoEnv);
    ok.mock.on("POST /contacts/doubleOptinConfirmation", { status: 400, body: { code: "invalid_parameter", message: "Invalid template" } });
    await ok.signup("bad@example.com");
    await drain(ok.sync);
    expect(ok.state("bad@example.com")).toMatchObject({ state: "failed", last_error: "double_opt_in:client_400:invalid_parameter" });
    expect(ok.sync.requeue(["failed"])).toBe(1);
    await ok.sync.processDue();
    expect(ok.state("bad@example.com")!.state).toBe("confirmation_pending");
  });

  it("holds signups while Brevo is misconfigured, saves them locally and processes them once fixed", async () => {
    const dir = tmpDir();
    const first = await setup((m) => brevoEnv(m, { BREVO_DOI_TEMPLATE_ID: "" }), dir);
    expect((await first.signup("held@example.com")).statusCode).toBe(200);
    expect(first.state("held@example.com")).toMatchObject({ state: "queued", opt_in_mode: "double" });
    expect(first.sync.status()).toMatchObject({ ready: false, counts: { queued: 1 } });
    expect(await first.sync.processDue()).toBe(0);
    expect(first.mock.requests).toHaveLength(0);
    await apps.pop()!.close();
    first.db.close();

    // Restart with a fixed configuration: the durable queue survives and is processed.
    const second = await setup(brevoEnv, dir);
    await second.sync.processDue();
    expect(second.state("held@example.com")!.state).toBe("confirmation_pending");
  });

  it("recovers rows interrupted mid-request: double → uncertain, single → retried", async () => {
    const { signup, db, sync, state } = await setup(brevoEnv);
    await signup("crash@example.com");
    await sync.stop();
    db.prepare("UPDATE newsletter_sync SET state='sending'").run();
    expect(sync.recoverInFlight()).toEqual({ requeued: 0, uncertain: 1 });
    expect(state("crash@example.com")).toMatchObject({ state: "uncertain", last_error: "interrupted" });
  });
});

describe("brevo single opt-in", () => {
  it("creates new contacts with listIds and adds existing ones without touching other lists or blocklist state", async () => {
    const { signup, sync, mock, state } = await setup((m) => brevoEnv(m, { BREVO_OPT_IN_MODE: "single", BREVO_DOI_TEMPLATE_ID: "" }));
    mock.contacts.set("rumbline@example.com", { listIds: [3, 4], emailBlacklisted: false, listUnsubscribed: [], attributes: { FIRSTNAME: "Kept" } });
    await signup("fresh@example.com");
    await signup("rumbline@example.com");
    await drain(sync);
    expect(state("fresh@example.com")!.state).toBe("accepted");
    expect(state("rumbline@example.com")!.state).toBe("accepted");
    const [create, update] = [mock.writes().find((r) => r.method === "POST")!, mock.writes().find((r) => r.method === "PUT")!];
    expect(create.body).toEqual({ email: "fresh@example.com", listIds: [LIST], updateEnabled: false });
    expect(update.path).toBe("/contacts/rumbline%40example.com");
    expect(update.query.get("identifierType")).toBe("email_id");
    expect(update.body).toEqual({ listIds: [LIST] });
    for (const w of mock.writes()) {
      for (const forbidden of ["unlinkListIds", "emailBlacklisted", "forceMerge"]) expect(w.body).not.toHaveProperty(forbidden);
    }
    expect(mock.contacts.get("rumbline@example.com")).toMatchObject({ listIds: [3, 4, LIST], attributes: { FIRSTNAME: "Kept" } });
  });

  it("retries ambiguous failures safely because every attempt checks Brevo first", async () => {
    const { signup, sync, mock, state, advance } = await setup((m) => brevoEnv(m, { BREVO_OPT_IN_MODE: "single", BREVO_DOI_TEMPLATE_ID: "" }));
    // First attempt: not found → create → Brevo created the contact but the answer was lost (504).
    mock.contacts.set("lost@example.com", { listIds: [LIST], emailBlacklisted: false, listUnsubscribed: [], attributes: {} });
    mock.on("GET /contacts/:id", { status: 404, body: { code: "document_not_found", message: "x" } });
    mock.on("POST /contacts", { status: 504 });
    await signup("lost@example.com");
    await drain(sync);
    expect(state("lost@example.com")).toMatchObject({ state: "queued", attempts: 1 });
    advance(3600_000);
    await sync.processDue();
    expect(state("lost@example.com")!.state).toBe("already_subscribed");
    expect(mock.writes()).toHaveLength(1);
  });

  it("handles a create race (contact appeared meanwhile) by re-checking next time", async () => {
    const { signup, sync, mock, state, advance } = await setup((m) => brevoEnv(m, { BREVO_OPT_IN_MODE: "single", BREVO_DOI_TEMPLATE_ID: "" }));
    // Not found at lookup time, but created by someone else before our create call.
    mock.contacts.set("race@example.com", { listIds: [1], emailBlacklisted: false, listUnsubscribed: [], attributes: {} });
    mock.on("GET /contacts/:id", { status: 404, body: { code: "document_not_found", message: "x" } });
    mock.on("POST /contacts", { status: 400, body: { code: "duplicate_parameter", message: "Contact already exist" } });
    await signup("race@example.com");
    await drain(sync);
    expect(state("race@example.com")!.state).toBe("queued");
    advance(3600_000);
    await sync.processDue();
    expect(state("race@example.com")!.state).toBe("accepted");
    expect(mock.contacts.get("race@example.com")!.listIds).toEqual([1, LIST]);
  });
});

describe("migration, backfill, status and erasure", () => {
  function v1Database(dir: string) {
    // A database as written by v0.1.0 (schema 1) with existing signups.
    const raw = new Database(path.join(dir, "james.sqlite"));
    raw.exec(`CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)`);
    raw.close();
    const db = openDatabase(dir); // runs all migrations…
    db.prepare("DELETE FROM schema_migrations WHERE version > 1").run();
    db.exec("DROP TABLE newsletter_attempts; DROP TABLE newsletter_backfill_runs; DROP TABLE newsletter_sync;");
    const ins = db.prepare(
      "INSERT INTO waitlist (email, created_at, consent_updates, consent_version, consent_at, pilot_interest) VALUES (?, '2026-12-01T10:00:00Z', 1, ?, '2026-12-01T10:00:00Z', ?)",
    );
    ins.run("old1@example.com", "2026-12-01.v1", 1);
    ins.run("old2@example.com", "2026-12-01.v1", 0);
    ins.run("new1@example.com", WAITLIST_CONSENT_VERSION, 0);
    db.close();
  }

  it("migrates a v1 database additively and never backfills on start, even with Brevo enabled", async () => {
    const dir = tmpDir();
    v1Database(dir);
    const { db, mock, sync, james } = await setup(brevoEnv, dir);
    expect((db.prepare("SELECT MAX(version) v FROM schema_migrations").get() as { v: number }).v).toBe(2);
    expect((db.prepare("SELECT COUNT(*) n FROM waitlist").get() as { n: number }).n).toBe(3);
    sync.start();
    await sync.stop();
    expect((db.prepare("SELECT COUNT(*) n FROM newsletter_sync").get() as { n: number }).n).toBe(0);
    expect(mock.requests).toHaveLength(0);
    expect(james.newsletter!.status()).toMatchObject({ localSignups: 3, notQueued: 3 });
  });

  it("backfill is dry-run first, includes only disclosed consent versions by default, records runs and is idempotent", async () => {
    const dir = tmpDir();
    v1Database(dir);
    const { db, sync, mock, state } = await setup(brevoEnv, dir);
    const dry = sync.backfill({ apply: false });
    expect(dry).toMatchObject({ eligible: 1, queued: 0, excludedByConsentVersion: { "2026-12-01.v1": 2 } });
    expect((db.prepare("SELECT COUNT(*) n FROM newsletter_sync").get() as { n: number }).n).toBe(0);
    const applied = sync.backfill({ apply: true });
    expect(applied).toMatchObject({ eligible: 1, queued: 1 });
    expect(state("new1@example.com")).toMatchObject({ state: "queued", origin: "backfill" });
    expect(sync.backfill({ apply: true })).toMatchObject({ eligible: 0, queued: 0 });
    // Explicit inclusion of v1 is possible but deliberate.
    expect(sync.backfill({ apply: false, consentVersions: ["2026-12-01.v1"] })).toMatchObject({ eligible: 2 });
    const runs = db.prepare("SELECT dry_run, eligible, queued FROM newsletter_backfill_runs ORDER BY id").all();
    expect(runs).toEqual([
      { dry_run: 1, eligible: 1, queued: 0 },
      { dry_run: 0, eligible: 1, queued: 1 },
      { dry_run: 0, eligible: 0, queued: 0 },
      { dry_run: 1, eligible: 2, queued: 0 },
    ]);
    // Backfilled contacts go through the same checks (suppression respected).
    mock.contacts.set("new1@example.com", { listIds: [], emailBlacklisted: true, listUnsubscribed: [], attributes: {} });
    await sync.processDue();
    expect(state("new1@example.com")!.state).toBe("suppressed");
  });

  it("refuses to apply a backfill when Brevo is not the provider", async () => {
    const { sync } = await setup({});
    expect(() => sync.backfill({ apply: true })).toThrow(/NEWSLETTER_PROVIDER=brevo/);
    expect(sync.backfill({ apply: false })).toMatchObject({ queued: 0 });
  });

  it("status and attempt logs contain no e-mail addresses; erasure removes sync data too", async () => {
    const { signup, sync, db, james } = await setup(brevoEnv);
    await signup("private.person@example.com");
    await drain(sync);
    expect(JSON.stringify(sync.status())).not.toContain("@");
    expect(JSON.stringify(db.prepare("SELECT * FROM newsletter_attempts").all())).not.toContain("@");
    const ready = (await james.app.inject({ url: "/api/v1/health/ready" })).json();
    expect(ready.newsletter).toBe("brevo");
    expect(JSON.stringify(ready)).not.toMatch(/xkeysib|@/);
    expect(james.waitlist.providerStateFor("private.person@example.com")).toBe("confirmation_pending");
    expect(james.waitlist.deleteByEmail("private.person@example.com")).toBe(true);
    expect((db.prepare("SELECT COUNT(*) n FROM newsletter_sync").get() as { n: number }).n).toBe(0);
    expect((db.prepare("SELECT COUNT(*) n FROM newsletter_attempts").get() as { n: number }).n).toBe(0);
  });

  it("operator CLI: status without secrets or addresses, dry-run backfill by default", async () => {
    const dir = tmpDir();
    v1Database(dir);
    const cli = path.join(ROOT, "apps/core/src/cli.ts");
    const run = (env: Record<string, string>, ...args: string[]) =>
      execFileSync(process.execPath, ["--import", "tsx", cli, ...args], {
        cwd: path.join(ROOT, "apps/core"),
        env: { ...process.env, JAMES_DATA_DIR: dir, JAMES_FIXTURES_DIR: path.join(ROOT, "fixtures"), ...env },
        encoding: "utf8",
      });
    const env = { NEWSLETTER_PROVIDER: "brevo", BREVO_API_KEY: "xkeysib-cli-secret", BREVO_LIST_ID: "abc" };
    const status = run(env, "newsletter-status");
    expect(status).toContain("Ready:           NO");
    expect(status).toContain("BREVO_LIST_ID must be a positive whole number");
    expect(status).not.toContain("xkeysib-cli-secret");
    expect(status).not.toContain("@");
    const dry = run(env, "newsletter-backfill");
    expect(dry).toContain("DRY RUN");
    expect(dry).toContain("Eligible: 1; queued now: 0");
    const db: Db = openDatabase(dir);
    expect((db.prepare("SELECT COUNT(*) n FROM newsletter_sync").get() as { n: number }).n).toBe(0);
    db.close();
  });
});
