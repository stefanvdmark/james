import fs from "node:fs";
import path from "node:path";
import { loadConfig } from "./config.js";
import { openDatabase } from "./db/database.js";
import { WaitlistService } from "./waitlist/service.js";
import { AuthSessions, hashPassword } from "./onboard/auth.js";
import { loadMapping } from "./adapters/mapping.js";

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
        const deleted = waitlist.deleteByEmail(args[0]);
        process.stdout.write(deleted ? "Deleted 1 signup.\n" : "No signup with that address.\n");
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
