/* eslint-disable @typescript-eslint/no-explicit-any */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { ConfigSchema, resolveMapping, SecretsSchema, type Secrets } from "@james/marine/schema";
import { createJamesServer, type JamesServer } from "../src/app.js";
import { hashPassword } from "../src/auth.js";
import { silentLogger } from "../src/adapters/common.js";
import { listen, waitFor } from "./helpers.js";

const PASSWORD = "correct horse battery staple";
let james: JamesServer | null = null;
afterEach(async () => {
  await james?.close();
  james = null;
});

async function start(over: Record<string, unknown>, secrets: Secrets = { passwordHash: hashPassword(PASSWORD) }) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "james-nav-app-"));
  const config = ConfigSchema.parse({ signalk: { enabled: false }, homeassistant: { enabled: false }, vnc: { enabled: false }, system: { services: [], internetProbe: null }, ...over });
  james = createJamesServer({ config, secrets, mapping: resolveMapping(config.mapping as object), configFile: "", secretsFile: "", dataDir, staticDir: dataDir, warnings: [], log: silentLogger });
  const port = await listen(james.server);
  const base = `http://127.0.0.1:${port}`;
  const res = await fetch(`${base}/api/v1/session/login`, { method: "POST", headers: { "Content-Type": "application/json", Origin: base }, body: JSON.stringify({ password: PASSWORD }) });
  const cookie = res.headers.get("set-cookie")!.split(";")[0]!;
  return { base, port, cookie };
}

describe("Navigation experiment wiring", () => {
  it("is off by default: no routes, no controller, flag false in bootstrap", async () => {
    const { base, cookie } = await start({});
    const boot = (await (await fetch(`${base}/api/v1/bootstrap`, { headers: { cookie } })).json()) as any;
    expect(boot.experiments).toEqual({ navigation: false, boatModel: false });
    expect((await fetch(`${base}/api/v1/opencpn/state`, { headers: { cookie } })).status).toBe(404);
    expect(james!.navigation).toBeNull();
  });

  it("requires a session and same-origin commands when on", async () => {
    const { base, cookie } = await start({ experiments: { navigation: true }, opencpn: { bridge: { enabled: true } } });
    expect((await fetch(`${base}/api/v1/opencpn/state`)).status).toBe(401);
    const st = (await (await fetch(`${base}/api/v1/opencpn/state`, { headers: { cookie } })).json()) as any;
    expect(st.bridge.state).toBe("not_configured"); // no token in secrets
    expect(st.navigationCommands).toBe("disabled");
    const body = JSON.stringify({ op: "nav.activate", requestId: "1", clientId: "c", confirm: true, args: { guid: "x" } });
    const cross = await fetch(`${base}/api/v1/opencpn/command`, { method: "POST", headers: { cookie, "Content-Type": "application/json", Origin: "http://evil.example" }, body });
    expect(cross.status).toBe(403);
    const same = (await (await fetch(`${base}/api/v1/opencpn/command`, { method: "POST", headers: { cookie, "Content-Type": "application/json", Origin: base }, body })).json()) as any;
    expect(same.outcome).toBe("failed");
    const bad = await fetch(`${base}/api/v1/opencpn/command`, { method: "POST", headers: { cookie, "Content-Type": "application/json", Origin: base }, body: "{}" });
    expect(bad.status).toBe(400);
  });

  it("pushes OpenCPN state over the existing stream WebSocket", async () => {
    const { port, cookie, base } = await start({ experiments: { navigation: true }, opencpn: { bridge: { enabled: true } } });
    const ws = new WebSocket(`ws://127.0.0.1:${port}/api/v1/stream`, { headers: { cookie, Origin: base } });
    const msgs: any[] = [];
    ws.on("message", (d) => msgs.push(JSON.parse(d.toString())));
    await waitFor(() => msgs.some((m) => m.type === "opencpn"));
    expect(msgs.find((m) => m.type === "opencpn").state.capabilities.length).toBeGreaterThan(10);
    ws.close();
  });

  it("validates the OpenCPN configuration: loopback bridge, https REST, token length", () => {
    expect(() => ConfigSchema.parse({ opencpn: { bridge: { url: "http://192.168.1.5:8091" } } })).toThrow();
    expect(() => ConfigSchema.parse({ opencpn: { rest: { url: "http://127.0.0.1:8443" } } })).toThrow();
    expect(ConfigSchema.parse({}).opencpn.navigationCommands).toBe("disabled");
    expect(SecretsSchema.safeParse({ opencpnBridgeToken: "short" }).success).toBe(false);
  });
});
