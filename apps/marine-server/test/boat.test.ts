/* eslint-disable @typescript-eslint/no-explicit-any */
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ConfigSchema, resolveMapping } from "@james/marine/schema";
import { createJamesServer, type JamesServer } from "../src/app.js";
import { silentLogger } from "../src/adapters/common.js";
import { hashPassword } from "../src/auth.js";
import { close, listen } from "./helpers.js";

let james: JamesServer | null = null;
let sk: http.Server | null = null;
afterEach(async () => {
  await james?.close();
  james = null;
  if (sk) await close(sk);
  sk = null;
});
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "james-boat-"));

async function start(o: { dataDir?: string; signalkUrl?: string; enabled?: boolean; password?: string; token?: string; demo?: boolean } = {}) {
  await james?.close();
  const dataDir = o.dataDir ?? tmp();
  const config = ConfigSchema.parse({
    vessel: { name: "Test Vessel" },
    auth: { mode: o.password ? "password" : "none" },
    signalk: { enabled: Boolean(o.signalkUrl), ...(o.signalkUrl ? { url: o.signalkUrl } : {}) },
    homeassistant: { enabled: false },
    vnc: { enabled: false },
    demo: { enabled: o.demo ?? true },
    experiments: { boatModel: o.enabled ?? true },
  });
  james = createJamesServer({ config, secrets: { ...(o.password ? { passwordHash: hashPassword(o.password) } : {}), signalkToken: o.token }, mapping: resolveMapping({}), configFile: "", secretsFile: "", dataDir, staticDir: tmp(), warnings: [], log: silentLogger, startAdapters: false });
  const base = `http://127.0.0.1:${await listen(james.server)}`;
  const call = async (method: string, p: string, body?: unknown, headers: Record<string, string> = {}) => {
    const r = await fetch(`${base}/api/v1/boat${p}`, { method, headers: { ...(body === undefined ? {} : { "Content-Type": "application/json" }), Origin: base, ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, body: (await r.json()) as any };
  };
  const ops = async (ops: object[], rev?: number, ds = "owner") => call("POST", `/${ds}/ops`, { baseRevision: rev ?? (await call("GET", `/${ds}`)).body.installation.revision, ops });
  return { base, call, ops, dataDir };
}

const wiring = {
  devices: { b: { name: "House bank", role: "storage", purpose: "house", status: "active" }, s: { id: "s", name: "Starlink", role: "consumer", type: "Satellite internet" } } as Record<string, unknown>,
  runs: { w: { id: "w", fromDeviceId: "b", toDeviceId: "s", conductors: [{ conductor: "positive" }] } } as Record<string, unknown>,
};
async function signalk(over: (url: string) => { status: number; body?: unknown } | null = () => null) {
  const requests: { method: string; url: string; auth?: string }[] = [];
  sk = http.createServer((q, s) => {
    requests.push({ method: q.method!, url: q.url!, auth: q.headers.authorization });
    const o = over(q.url!) ?? (q.url!.endsWith("/wiringDevices") ? { status: 200, body: wiring.devices } : q.url!.endsWith("/wiringWireRuns") ? { status: 200, body: wiring.runs } : { status: 404 });
    s.writeHead(o.status, { "Content-Type": "application/json" }).end(typeof o.body === "string" ? o.body : JSON.stringify(o.body ?? {}));
  });
  return { url: `http://127.0.0.1:${await listen(sk)}`, requests };
}

describe("My Boat API", () => {
  it("does not exist when the experiment is off", async () => {
    const { call, dataDir, base } = await start({ enabled: false });
    expect((await call("GET", "/owner")).status).toBe(404);
    expect(((await (await fetch(`${base}/api/v1/bootstrap`)).json()) as any).experiments.boatModel).toBe(false);
    expect(fs.existsSync(path.join(dataDir, "boat"))).toBe(false);
  });
  it("needs a session and refuses other origins", async () => {
    const { call } = await start({ password: "pw" });
    expect((await call("GET", "/owner")).status).toBe(401);
    expect((await call("POST", "/owner/ops", { baseRevision: 0, ops: [] }, { Origin: "http://evil.example" })).status).toBe(403);
  });
  it("saves, survives a restart, and undoes", async () => {
    const a = await start();
    const r = await a.ops([{ op: "addDevice", id: "x", kind: "starlink" }, { op: "setWizard", step: "draft" }], 0);
    expect(r).toMatchObject({ status: 200, body: { installation: { revision: 1, vessel: { name: "Test Vessel" }, wizard: { step: "draft" } } } });
    const id = r.body.installation.id;
    const b = await start({ dataDir: a.dataDir });
    const again = (await b.call("GET", "/owner")).body;
    expect(again.installation).toEqual(r.body.installation);
    expect(again.history[0].summary).toBe("Add Starlink");
    const u = await b.call("POST", "/owner/undo", { baseRevision: 1 });
    expect(u.body).toMatchObject({ undid: "Add Starlink", installation: { id, revision: 2, devices: [] } });
    expect((await b.call("POST", "/owner/undo", { baseRevision: 2 })).status).toBe(422);
    // An undo can itself be undone.
    const redo = await b.call("POST", "/owner/undo", { baseRevision: 2, changeId: u.body.history[0].id });
    expect(redo.body.installation.devices).toHaveLength(1);
  });
  it("reports a conflict when two devices edit the same version", async () => {
    const { ops } = await start();
    await ops([{ op: "addDevice", id: "a", kind: "router" }], 0);
    const late = await ops([{ op: "addDevice", id: "b", kind: "fridge" }], 0);
    expect(late.status).toBe(409);
    expect(late.body).toMatchObject({ error: "conflict", installation: { revision: 1, devices: [{ id: "a" }] } });
  });
  it("rejects invalid operations as a whole", async () => {
    const { ops, call } = await start();
    expect((await ops([{ op: "addDevice", kind: "router" }, { op: "removeDevice", id: "nope" }], 0)).status).toBe(422);
    for (const bad of [{ op: "switchOff", id: "x" }, { op: "addDevice", kind: "reactor" }, { op: "setPosition", id: "x" }, { op: "setPosition", id: "x", x: 1e9 }]) expect((await ops([bad], 0)).status).toBe(400);
    expect((await call("GET", "/owner")).body.installation).toMatchObject({ revision: 0, devices: [] });
  });
  it("keeps the example boat and the owner's boat apart", async () => {
    const { call, ops } = await start();
    const demo = (await call("GET", "/demo")).body.installation;
    expect(demo).toMatchObject({ dataset: "demo", vessel: { name: "Lento y contento" } });
    await ops([{ op: "addDevice", kind: "fridge" }], demo.revision, "demo");
    expect((await call("GET", "/owner")).body.installation.devices).toEqual([]);
    expect((await call("POST", "/demo/import/preview", {})).body.available).toBe(false);
    const off = await start({ demo: false });
    expect((await off.call("GET", "/demo")).status).toBe(404);
  });
  it("gives a second owner the same drawing and a fresh map", async () => {
    const pick = { op: "chooseTemplate", template: { id: "bavaria-39-cruiser-3c2h", version: 1 } };
    const one = await start();
    const first = (await one.ops([pick, { op: "addDevice", kind: "starlink" }])).body.installation;
    const two = await start();
    const second = (await two.ops([pick])).body.installation;
    expect(second.template).toEqual(first.template);
    expect(second.devices).toEqual([]);
    expect(second.id).not.toBe(first.id);
    const t = (await two.call("GET", "/catalogue/bavaria-39-cruiser-3c2h/1")).body;
    expect(JSON.stringify(t)).not.toMatch(/Test Vessel|starlink/i);
  });
  it("never overwrites a map it cannot read", async () => {
    const a = await start();
    await a.ops([{ op: "addDevice", kind: "fridge" }]);
    const f = path.join(a.dataDir, "boat/owner.json");
    fs.writeFileSync(f, "{ broken");
    const b = await start({ dataDir: a.dataDir });
    expect((await b.call("GET", "/owner")).status).toBe(503);
    expect((await b.ops([{ op: "addDevice", kind: "fridge" }], 0)).status).toBe(503);
    expect(fs.readFileSync(f, "utf8")).toBe("{ broken");
  });
  it("starting over keeps a backup", async () => {
    const { ops, call, dataDir } = await start();
    await ops([{ op: "addDevice", kind: "fridge" }]);
    expect((await call("POST", "/owner/reset", { baseRevision: 1 })).status).toBe(400);
    expect((await call("POST", "/owner/reset", { baseRevision: 1, confirm: true })).body.installation).toMatchObject({ revision: 2, devices: [] });
    expect(fs.readdirSync(path.join(dataDir, "boat")).some((f) => f.endsWith(".bak.json"))).toBe(true);
  });
  it("proposes and applies a sentence through the normal edit path", async () => {
    const { ops, call } = await start();
    await ops([{ op: "chooseTemplate", template: { id: "bavaria-39-cruiser-3c2h", version: 1 } }, { op: "addDevice", id: "inv", kind: "inverter" }]);
    const r = (await call("POST", "/owner/tell", { text: "The inverter is under the chart table" })).body;
    expect(r).toMatchObject({ status: "proposal", summary: ["Inverter: place is under the chart table (Navigation table)"] });
    expect((await call("GET", "/owner")).body.installation.revision).toBe(1);
    const done = (await call("POST", "/owner/ops", { baseRevision: 1, ops: r.ops, source: "text" })).body.installation;
    expect(done.devices[0].location).toMatchObject({ zoneId: "nav-table", evidence: [{ source: "text" }] });
  });
});

describe("Signal K Wiring adapter", () => {
  it("previews and imports twice without duplicates, with GET requests only and a hidden token", async () => {
    const s = await signalk();
    const { call, ops } = await start({ signalkUrl: s.url, token: "secret-token" });
    const go = async () => {
      const p = (await call("POST", "/owner/import/preview", {})).body;
      const rev = (await call("GET", "/owner")).body.installation.revision;
      return { p, r: (await call("POST", "/owner/import/apply", { baseRevision: rev, snapshot: p.snapshot })).body };
    };
    const one = await go();
    expect(one.p.preview.items.map((i: any) => i.status)).toEqual(["new", "new"]);
    const inst = one.r.installation;
    expect(inst.connections).toHaveLength(1);
    const rejected = await ops([{ op: "review", id: inst.connections[0].id, review: "rejected" }]);
    expect(rejected.status).toBe(200);
    const two = await go();
    expect(two.p.preview.items.map((i: any) => i.status)).toEqual(["linked", "linked"]);
    expect(two.r.installation).toMatchObject({ devices: [{}, {}], cables: [{}], connections: [{ review: "rejected" }] });
    expect(two.r.installation.devices).toHaveLength(2);
    expect(s.requests.every((q) => q.method === "GET" && q.auth === "Bearer secret-token" && q.url.startsWith("/signalk/v2/api/resources/wiring"))).toBe(true);
    expect(JSON.stringify([one, two])).not.toContain("secret-token");
  });
  it.each([
    ["not installed", () => ({ status: 404 }), "not_installed"],
    ["no permission", () => ({ status: 401 }), "permission"],
    ["server error", () => ({ status: 500 }), "unreachable"],
    ["another version", () => ({ status: 200, body: { a: { title: "x" } } }), "incompatible"],
    ["not JSON", () => ({ status: 200, body: "<html>" }), "incompatible"],
    ["a list", () => ({ status: 200, body: [] }), "incompatible"],
  ])("explains %s and leaves the map alone", async (_n, reply, problem) => {
    const s = await signalk(reply);
    const { call, ops } = await start({ signalkUrl: s.url });
    await ops([{ op: "addDevice", kind: "fridge" }]);
    const r = await call("POST", "/owner/import/preview", {});
    expect(r).toMatchObject({ status: 200, body: { available: false, problem } });
    expect((await call("GET", "/owner")).body.installation).toMatchObject({ revision: 1, devices: [{ kind: "fridge" }] });
  });
  it("handles an unreachable server and an old version without cables", async () => {
    const down = await start({ signalkUrl: "http://127.0.0.1:9" });
    expect((await down.call("POST", "/owner/import/preview", {})).body.problem).toBe("unreachable");
    const s = await signalk((u) => (u.endsWith("wiringWireRuns") ? { status: 404 } : null));
    const old = await start({ signalkUrl: s.url });
    const p = (await old.call("POST", "/owner/import/preview", {})).body;
    expect(p.preview.cables).toBeNull();
    expect(p.preview.warnings).toHaveLength(2);
  });
});
