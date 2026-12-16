import fs from "node:fs";
import readline from "node:readline";
import { Writable } from "node:stream";
import WebSocket from "ws";
import { hashPassword } from "./auth.js";
import { ConfigError, loadConfig } from "./config.js";
import { writeJsonAtomic } from "./persist.js";

let lineReader: { rl: readline.Interface; it: AsyncIterator<string> } | null = null;

/**
 * Read a line without echoing it (passwords, tokens). One readline interface is
 * shared by all prompts, so piped input (several lines at once) also works.
 */
async function askHidden(prompt: string): Promise<string> {
  process.stdout.write(prompt);
  if (!lineReader) {
    const muted = new Writable({ write: (_c, _e, cb) => cb() });
    const rl = readline.createInterface({ input: process.stdin, output: muted, terminal: Boolean(process.stdin.isTTY) });
    lineReader = { rl, it: rl[Symbol.asyncIterator]() };
  }
  const r = await lineReader.it.next();
  process.stdout.write("\n");
  return r.done ? "" : String(r.value);
}

function closePrompts(): void {
  lineReader?.rl.close();
  lineReader = null;
}

function updateSecrets(file: string, patch: Record<string, string>): void {
  let cur: Record<string, unknown> = {};
  if (fs.existsSync(file)) cur = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
  const next = { ...cur, ...patch };
  try {
    writeJsonAtomic(file, next, 0o600);
  } catch (err) {
    // On the boat server the config directory is root-owned and only secrets.json
    // itself belongs to the "james" user, so a temp file + rename is not possible.
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== "EACCES" && code !== "EPERM") throw err;
    fs.writeFileSync(file, JSON.stringify(next, null, 2) + "\n", { mode: 0o600 });
  }
  fs.chmodSync(file, 0o600);
}

const HELP = `James marine interface

Usage: node server.mjs [command]

  (no command)            start the server
  check-config            validate configuration, mapping and secrets (prints no secrets)
  set-password            set the James sign-in password (stored as a scrypt hash in the secrets file)
  hash-password           print a scrypt hash for a password (for manual secrets files)
  set-ha-token            store a Home Assistant long-lived access token in the secrets file
  set-opencpn-token       store the james_bridge_pi token (experimental Navigation view); reads a
                          token file path as argument or the token from stdin
  request-signalk-token   ask Signal K for a read-only device token (approve it in the Signal K admin UI)
  discover-ha             list Home Assistant sensor entities (read-only) to help write the mapping
`;

export async function runCli(cmd: string): Promise<number> {
  try {
    return await runCommand(cmd);
  } finally {
    closePrompts();
  }
}

async function runCommand(cmd: string): Promise<number> {
  const env = process.env;
  switch (cmd) {
    case "help":
    case "--help":
    case "-h":
      process.stdout.write(HELP);
      return 0;
    case "hash-password": {
      const pw = await askHidden("Password: ");
      if (pw.length < 8) return fail("Use at least 8 characters.");
      process.stdout.write(hashPassword(pw) + "\n");
      return 0;
    }
    case "set-password":
    case "set-ha-token": {
      const file = secretsFileFrom(env);
      if (cmd === "set-password") {
        const pw = await askHidden("New James password: ");
        if (pw.length < 8) return fail("Use at least 8 characters.");
        if ((await askHidden("Repeat password: ")) !== pw) return fail("Passwords do not match.");
        updateSecrets(file, { passwordHash: hashPassword(pw) });
      } else {
        const token = (await askHidden("Home Assistant long-lived access token: ")).trim();
        if (token.length < 20) return fail("That does not look like a token.");
        updateSecrets(file, { homeassistantToken: token });
      }
      process.stdout.write(`Saved to ${file} (mode 600). Restart James to apply.\n`);
      return 0;
    }
    case "set-opencpn-token": {
      const file = secretsFileFrom(env);
      const src = process.argv[3];
      let token: string;
      if (src) {
        token = fs.readFileSync(src, "utf8").trim();
      } else token = (await askHidden("OpenCPN bridge token (from <OpenCPN data dir>/plugins/james_bridge/token): ")).trim();
      if (!/^[A-Za-z0-9]{32,200}$/.test(token)) return fail("That does not look like a bridge token (32+ letters/digits).");
      updateSecrets(file, { opencpnBridgeToken: token });
      process.stdout.write(`Saved to ${file} (mode 600). Restart James to apply.\n`);
      return 0;
    }
    case "check-config": {
      try {
        const c = loadConfig(env);
        const sk = c.mapping.signalk.size;
        const ha = c.mapping.homeassistant.size;
        process.stdout.write(
          [
            `Configuration OK: ${c.configFile}`,
            `  vessel: ${c.config.vessel.name}`,
            `  listen: ${c.config.server.host}:${c.config.server.port} (auth: ${c.config.auth.mode})`,
            `  Signal K: ${c.config.signalk.enabled ? c.config.signalk.url : "disabled"} — ${sk} metrics, token ${c.secrets.signalkToken ? "set" : "not set"}`,
            `  Home Assistant: ${c.config.homeassistant.enabled ? c.config.homeassistant.url : "disabled"} — ${ha} metrics, token ${c.secrets.homeassistantToken ? "set" : "not set"}`,
            `  remote desktop: ${c.config.vnc.enabled ? c.config.vnc.upstream : "disabled"}`,
            `  navigation experiment: ${c.config.experiments.navigation ? "on" : "off"} — bridge ${c.config.opencpn.bridge.enabled ? c.config.opencpn.bridge.url : "disabled"}, token ${c.secrets.opencpnBridgeToken ? "set" : "not set"}; REST ${c.config.opencpn.rest.enabled ? c.config.opencpn.rest.url : "disabled"}; route activation from James ${c.config.opencpn.navigationCommands}`,
            `  applications: ${c.config.apps.map((a) => a.id).join(", ") || "none"}`,
            `  data dir: ${c.dataDir}`,
            ...c.warnings.map((w) => `  warning: ${w}`),
            "",
          ].join("\n"),
        );
        return 0;
      } catch (err) {
        return fail(err instanceof ConfigError ? err.message : String(err));
      }
    }
    case "request-signalk-token":
      return requestSignalKToken(env);
    case "discover-ha":
      return discoverHa(env);
    default:
      process.stdout.write(HELP);
      return 64;
  }
}

function fail(msg: string): number {
  process.stderr.write(`error: ${msg}\n`);
  return 1;
}

function secretsFileFrom(env: NodeJS.ProcessEnv): string {
  try {
    return loadConfig(env).secretsFile;
  } catch {
    // Config may be incomplete (e.g. no password yet): fall back to the default location.
    return env.JAMES_SECRETS ?? "config/secrets.json";
  }
}

/** Signal K access request flow: the admin approves a read-only device in the Signal K UI. */
async function requestSignalKToken(env: NodeJS.ProcessEnv): Promise<number> {
  let url = "http://127.0.0.1:3000";
  let file = secretsFileFrom(env);
  try {
    const c = loadConfig(env);
    url = c.config.signalk.url;
    file = c.secretsFile;
  } catch {
    /* use defaults */
  }
  const base = url.replace(/\/+$/, "");
  const clientId = `james-interface-${Math.random().toString(36).slice(2, 10)}`;
  const res = await fetch(`${base}/signalk/v1/access/requests`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ clientId, description: "James marine interface (read-only)", permissions: "readonly" }),
  });
  if (res.status === 404 || res.status === 405) return fail("Signal K security appears to be disabled (no access requests). No token is needed.");
  if (!res.ok && res.status !== 202) return fail(`Signal K answered HTTP ${res.status}.`);
  const body = (await res.json()) as { href?: string; state?: string };
  if (!body.href) return fail("Signal K did not return a request URL.");
  process.stdout.write("Access request sent. Approve “James marine interface (read-only)” in Signal K → Security → Access Requests (read-only).\nWaiting");
  for (let i = 0; i < 120; i++) {
    await new Promise((r) => setTimeout(r, 5000));
    process.stdout.write(".");
    const r = await fetch(`${base}${body.href}`);
    const s = (await r.json()) as { state?: string; accessRequest?: { permission?: string; token?: string } };
    if (s.state === "COMPLETED") {
      process.stdout.write("\n");
      if (s.accessRequest?.permission !== "APPROVED" || !s.accessRequest.token) return fail("The request was denied.");
      updateSecrets(file, { signalkToken: s.accessRequest.token });
      process.stdout.write(`Token stored in ${file} (mode 600). Restart James to apply.\n`);
      return 0;
    }
  }
  return fail("Timed out after 10 minutes.");
}

/** Read-only listing of sensor entities (get_states), for writing the mapping. */
async function discoverHa(env: NodeJS.ProcessEnv): Promise<number> {
  let c;
  try {
    c = loadConfig(env);
  } catch (err) {
    return fail((err as Error).message);
  }
  if (!c.secrets.homeassistantToken) return fail("No homeassistantToken in the secrets file. Run set-ha-token first.");
  const url = c.config.homeassistant.url.replace(/\/+$/, "").replace(/^http/, "ws") + "/api/websocket";
  const ws = new WebSocket(url, { handshakeTimeout: 8000 });
  const result = await new Promise<unknown[] | string>((resolve) => {
    ws.on("message", (d) => {
      const m = JSON.parse(d.toString()) as { type: string; success?: boolean; result?: unknown[] };
      if (m.type === "auth_required") ws.send(JSON.stringify({ type: "auth", access_token: c.secrets.homeassistantToken }));
      else if (m.type === "auth_invalid") resolve("Home Assistant rejected the token.");
      else if (m.type === "auth_ok") ws.send(JSON.stringify({ id: 1, type: "get_states" }));
      else if (m.type === "result") resolve(m.success && Array.isArray(m.result) ? m.result : "get_states failed");
    });
    ws.on("error", (e) => resolve(`Cannot connect: ${e.message}`));
  });
  ws.close();
  if (typeof result === "string") return fail(result);
  const rows = (result as { entity_id: string; state: string; attributes?: Record<string, unknown> }[])
    .filter((e) => /^(sensor|binary_sensor)\./.test(e.entity_id))
    .map((e) => `${e.entity_id.padEnd(48)} ${String(e.state).padEnd(12)} ${String(e.attributes?.unit_of_measurement ?? "").padEnd(5)} ${String(e.attributes?.device_class ?? "")}`);
  process.stdout.write(rows.join("\n") + "\n");
  return 0;
}
