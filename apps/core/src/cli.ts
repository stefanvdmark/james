import fs from "node:fs";
import path from "node:path";
import { loadConfig } from "./config.js";
import { openDatabase } from "./db/database.js";
import { WaitlistService } from "./waitlist/service.js";
import { AuthSessions, hashPassword } from "./onboard/auth.js";
import { loadMapping } from "./adapters/mapping.js";
import { NewsletterSync } from "./newsletter/sync.js";
import { loadLocalContent, loadStarterPosts } from "./content/files.js";
import { assertDevCms, bootstrapLocalGhost, createCrossSiteFixture, seedDrafts } from "./content/ghostAdmin.js";

/**
 * Operator-only command line. It runs inside the container (docker exec) and talks
 * to the database file directly; none of this is exposed over HTTP.
 */

const HELP = `James operator CLI

Usage: node apps/core/dist/cli.mjs <command> [options]

Waiting list
  waitlist-count                       Number of signups
  waitlist-export [--out FILE]         Export all signups as CSV (stdout by default)
  waitlist-delete <email>              Delete one signup by email address (erasure request)

Newsletter (Brevo sync of the waiting list; never prints e-mail addresses)
  newsletter-status [--json]           Configuration problems, opt-in mode, queue counts
  newsletter-backfill [--apply] [--consent-version V]... [--limit N]
                                       Queue existing signups for Brevo. Dry run unless --apply.
                                       Default: only consent versions that disclosed the e-mail service.
  newsletter-retry [--failed] [--uncertain]
                                       Re-queue failed rows (and, explicitly, uncertain double opt-ins —
                                       check Brevo first: retrying may send a second confirmation e-mail)
  newsletter-refresh                   Mark pending double opt-ins confirmed when Brevo shows them on the list

Content
  content-check                        Validate content/our-story.md, roadmap.json and starter posts
  cms-dev-bootstrap [--allow-host H]   LOCAL Ghost only: owner (GHOST_DEV_OWNER_EMAIL / _PASSWORD), private
                                       site, members off, "James website" integration; prints the keys
  cms-seed-drafts [--allow-host H]     LOCAL Ghost only: create the starter articles as drafts
                                       (needs JAMES_CMS_ADMIN_URL and JAMES_CMS_ADMIN_API_KEY)
  cms-dev-fixtures [--allow-host H]    LOCAL Ghost only: create the "xsite-" cross-site isolation dataset

Data
  backup <FILE>                        Consistent online backup of the SQLite database

Assistant
  ai-usage                            Today's AI request count and token usage

Onboard
  hash-password                        Create a value for JAMES_ONBOARD_PASSWORD_HASH (reads the password from stdin)
  revoke-sessions                      Sign out every onboard browser session
  check-mapping <FILE>                 Validate a Signal K / Home Assistant mapping file
`;

async function readSecret(prompt: string): Promise<string> {
  const stdin = process.stdin;
  if (!stdin.isTTY) {
    const chunks: Buffer[] = [];
    for await (const c of stdin) chunks.push(c as Buffer);
    return Buffer.concat(chunks).toString("utf8").replace(/\r?\n$/, "");
  }
  // Interactive: read without echoing the password.
  process.stderr.write(prompt);
  stdin.setRawMode(true);
  stdin.resume();
  return new Promise((resolve, reject) => {
    let value = "";
    const onData = (buf: Buffer) => {
      for (const ch of buf.toString("utf8")) {
        if (ch === "\r" || ch === "\n" || ch === "\u0004") {
          stdin.setRawMode(false);
          stdin.pause();
          stdin.removeListener("data", onData);
          process.stderr.write("\n");
          resolve(value);
          return;
        }
        if (ch === "\u0003") {
          stdin.setRawMode(false);
          reject(new Error("Cancelled"));
          return;
        }
        if (ch === "\u007f") value = value.slice(0, -1);
        else value += ch;
      }
    };
    stdin.on("data", onData);
  });
}

async function main(argv: string[]): Promise<number> {
  const [cmd, ...args] = argv;
  if (!cmd || cmd === "help" || cmd === "--help") {
    process.stdout.write(HELP);
    return 0;
  }

  if (cmd === "hash-password") {
    const pw = await readSecret("New onboard password (min. 10 characters): ");
    try {
      process.stdout.write(`${hashPassword(pw)}\n`);
      return 0;
    } catch (err) {
      process.stderr.write(`${(err as Error).message}\n`);
      return 1;
    }
  }

  if (cmd === "check-mapping") {
    if (!args[0]) {
      process.stderr.write("Usage: check-mapping <FILE>\n");
      return 2;
    }
    try {
      const m = loadMapping(args[0]);
      process.stdout.write(
        `OK: ${Object.keys(m.signalk.measurements).length} Signal K, ${Object.keys(m.homeassistant.measurements).length} Home Assistant measurements; ${m.homeassistant.mirrors.length} ignored mirrors.\n`,
      );
      return 0;
    } catch (err) {
      process.stderr.write(`Invalid mapping: ${(err as Error).message}\n`);
      return 1;
    }
  }

  const flagValues = (flag: string) => args.flatMap((a, i) => (a === flag && args[i + 1] ? [args[i + 1]!] : []));

  if (cmd === "content-check" || cmd === "cms-seed-drafts" || cmd === "cms-dev-bootstrap" || cmd === "cms-dev-fixtures") {
    const config = loadConfig({ ...process.env, JAMES_MODE: "demo" });
    if (!config.contentDir) {
      process.stderr.write("Content directory not found; set JAMES_CONTENT_DIR.\n");
      return 1;
    }
    try {
      if (cmd === "content-check") {
        const c = loadLocalContent(config.contentDir);
        const posts = loadStarterPosts(config.contentDir);
        process.stdout.write(
          `OK: story "${c.story.title}" (${c.story.html.replace(/<[^>]+>/g, " ").split(/\s+/).filter(Boolean).length} words), ` +
            `roadmap with ${c.roadmap.items.length} items (last reviewed ${c.roadmap.lastReviewed}), ${posts.length} starter drafts.\n`,
        );
        return 0;
      }
      const allow = flagValues("--allow-host");
      if (cmd === "cms-dev-bootstrap") {
        const url = process.env.JAMES_CMS_ADMIN_URL ?? "http://localhost:2368";
        assertDevCms(url, allow);
        const email = process.env.GHOST_DEV_OWNER_EMAIL;
        const password = process.env.GHOST_DEV_OWNER_PASSWORD;
        if (!email || !password) {
          process.stderr.write("Set GHOST_DEV_OWNER_EMAIL and GHOST_DEV_OWNER_PASSWORD (min. 10 characters) for the local owner account.\n");
          return 2;
        }
        const r = await bootstrapLocalGhost({ url, email, password, name: process.env.GHOST_DEV_OWNER_NAME ?? "Local editor" });
        process.stdout.write(
          `# Local Ghost ready (${r.ownerCreated ? "owner created" : "existing owner"}). Development values — keep out of Git.\n` +
            `JAMES_CMS_PROVIDER=ghost\nJAMES_CMS_URL=${url}\nJAMES_CMS_CONTENT_API_KEY=${r.contentKey}\n` +
            `# Only for cms-seed-drafts; never give this to the running James service:\nJAMES_CMS_ADMIN_URL=${url}\nJAMES_CMS_ADMIN_API_KEY=${r.adminKey}\n`,
        );
        return 0;
      }
      const url = process.env.JAMES_CMS_ADMIN_URL;
      const key = process.env.JAMES_CMS_ADMIN_API_KEY;
      if (!url || !key) {
        process.stderr.write("Set JAMES_CMS_ADMIN_URL and JAMES_CMS_ADMIN_API_KEY (from cms-dev-bootstrap) for this command only.\n");
        return 2;
      }
      assertDevCms(url, allow);
      if (cmd === "cms-dev-fixtures") {
        for (const r of await createCrossSiteFixture({ url, adminKey: key })) process.stdout.write(`${r.slug}: ${r.result}\n`);
        return 0;
      }
      const results = await seedDrafts({ url, adminKey: key, siteTagName: process.env.JAMES_CMS_SITE_TAG_NAME ?? "#site-james", posts: loadStarterPosts(config.contentDir) });
      for (const r of results) process.stdout.write(`${r.result === "created_draft" ? "created draft" : "already exists"}: ${r.slug}\n`);
      process.stdout.write("Drafts are not public. Review and publish them in Ghost Admin.\n");
      return 0;
    } catch (err) {
      process.stderr.write(`${(err as Error).message}\n`);
      return 1;
    }
  }

  // Commands below need the database. Only data-dir related settings are required.
  const config = loadConfig({ ...process.env, JAMES_MODE: "demo" });
  const db = openDatabase(config.dataDir);
  try {
    const waitlist = new WaitlistService(db);
    switch (cmd) {
      case "waitlist-count":
        process.stdout.write(`${waitlist.count()}\n`);
        return 0;
      case "waitlist-export": {
        const csv = waitlist.toCsv();
        const i = args.indexOf("--out");
        if (i >= 0 && args[i + 1]) {
          fs.writeFileSync(args[i + 1]!, csv, { mode: 0o600 });
          process.stderr.write(`Exported ${waitlist.count()} rows to ${args[i + 1]}\n`);
        } else process.stdout.write(csv);
        return 0;
      }
      case "waitlist-delete": {
        if (!args[0]) {
          process.stderr.write("Usage: waitlist-delete <email>\n");
          return 2;
        }
        const providerState = waitlist.providerStateFor(args[0]);
        const deleted = waitlist.deleteByEmail(args[0]);
        process.stdout.write(deleted ? "Deleted 1 signup.\n" : "No signup with that address.\n");
        if (deleted && providerState && providerState !== "queued" && providerState !== "failed") {
          process.stdout.write(
            `Note: this address was synchronised to Brevo (state: ${providerState}). Delete or unsubscribe the contact in Brevo as well — James does not delete Brevo contacts.\n`,
          );
        }
        return 0;
      }
      case "backup": {
        if (!args[0]) {
          process.stderr.write("Usage: backup <FILE>   (e.g. /data/backups/james-2026-12-01.sqlite)\n");
          return 2;
        }
        fs.mkdirSync(path.dirname(args[0]), { recursive: true });
        // SQLite online backup: consistent even while James is running.
        await db.backup(args[0]);
        fs.chmodSync(args[0], 0o600);
        process.stdout.write(`Backup written to ${args[0]}\n`);
        return 0;
      }
      case "ai-usage": {
        const day = new Date().toISOString().slice(0, 10);
        const row = db.prepare("SELECT * FROM ai_usage WHERE day = ?").get(day) ?? { day, requests: 0 };
        process.stdout.write(`${JSON.stringify(row)}\n`);
        return 0;
      }
      case "newsletter-status": {
        const st = new NewsletterSync(db, config.newsletter).status();
        if (args.includes("--json")) {
          process.stdout.write(`${JSON.stringify(st, null, 2)}\n`);
          return 0;
        }
        const lines = [
          `Provider:        ${st.provider}${st.provider === "brevo" ? ` (${st.mode ?? "?"} opt-in, list ${st.listId ?? "not set"})` : ""}`,
          `Ready:           ${st.ready ? "yes" : "NO — signups are saved locally and wait in the queue"}`,
          ...st.problems.map((p) => `Problem:         ${p}`),
          `Local signups:   ${st.localSignups} (${st.notQueued} without a provider record)`,
          `Queue:           ${Object.entries(st.counts).map(([k, v]) => `${k}=${v}`).join(", ")}`,
          `Held:            ${st.held} ${st.ready ? "queued for another list/opt-in mode than configured" : "queued until the configuration is complete"}`,
          `Oldest queued:   ${st.oldestQueuedAt ?? "-"}`,
          `Last 24h calls:  ${Object.entries(st.attemptsLast24h).map(([k, v]) => `${k}=${v}`).join(", ") || "-"}`,
        ];
        process.stdout.write(lines.join("\n") + "\n");
        return 0;
      }
      case "newsletter-backfill": {
        const versions = flagValues("--consent-version");
        const limitArg = flagValues("--limit")[0];
        const apply = args.includes("--apply");
        try {
          const r = new NewsletterSync(db, config.newsletter).backfill({ apply, consentVersions: versions, limit: limitArg ? Number(limitArg) : undefined });
          process.stdout.write(
            `${apply ? "APPLIED" : "DRY RUN (nothing queued; add --apply)"}\n` +
              `Consent versions included: ${r.consentVersions.join(", ")}\n` +
              `Eligible: ${r.eligible}; queued now: ${r.queued}; already tracked: ${r.alreadyTracked}\n` +
              `Not eligible (by consent version): ${JSON.stringify(r.excludedByConsentVersion)}\n` +
              (apply ? "The running James service sends queued rows within ~15 s; follow progress with newsletter-status.\n" : ""),
          );
          return 0;
        } catch (err) {
          process.stderr.write(`${(err as Error).message}\n`);
          return 1;
        }
      }
      case "newsletter-retry": {
        const states: ("failed" | "uncertain")[] = [];
        if (args.includes("--failed") || args.length === 0) states.push("failed");
        if (args.includes("--uncertain")) states.push("uncertain");
        const n = new NewsletterSync(db, config.newsletter).requeue(states);
        process.stdout.write(`Re-queued ${n} row(s) (${states.join(", ")}). The running service picks them up within ~15 s.\n`);
        return 0;
      }
      case "newsletter-refresh": {
        try {
          const r = await new NewsletterSync(db, config.newsletter).refreshPending();
          process.stdout.write(`Checked ${r.checked}: confirmed ${r.confirmed}, still pending ${r.stillPending}, errors ${r.errors}.\n`);
          return r.errors ? 1 : 0;
        } catch (err) {
          process.stderr.write(`${(err as Error).message}\n`);
          return 1;
        }
      }
      case "revoke-sessions": {
        const n = new AuthSessions(db, 1).revokeAll();
        process.stdout.write(`Revoked ${n} session(s).\n`);
        return 0;
      }
      default:
        process.stderr.write(`Unknown command: ${cmd}\n\n${HELP}`);
        return 2;
    }
  } finally {
    db.close();
  }
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (err) => {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  },
);
