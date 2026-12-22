import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { expect, type Locator, type Page } from "@playwright/test";

const freePort = () =>
  new Promise<number>((resolve) => {
    const s = net.createServer().listen(0, "127.0.0.1", () => {
      const { port } = s.address() as net.AddressInfo;
      s.close(() => resolve(port));
    });
  });

/** A real James process with a throwaway data folder. */
export class James {
  private child: ChildProcess | null = null;
  readonly dir = fs.mkdtempSync(path.join(os.tmpdir(), "james-marine-e2e-"));
  port = 0;
  constructor(private readonly o: { boatModel?: boolean; signalk?: string } = {}) {}

  get url() {
    return `http://127.0.0.1:${this.port}`;
  }
  async start() {
    this.port ||= await freePort();
    const config = path.join(this.dir, "james.config.json");
    fs.writeFileSync(config, JSON.stringify({
      vessel: { name: "Wind Rose" },
      auth: { mode: "none" },
      signalk: this.o.signalk ? { enabled: true, url: this.o.signalk } : { enabled: false },
      homeassistant: { enabled: false },
      vnc: { enabled: false },
      demo: { enabled: true },
      experiments: { boatModel: this.o.boatModel ?? true },
    }));
    this.child = spawn(process.execPath, ["apps/marine-server/dist/server.mjs"], {
      env: { ...process.env, JAMES_CONFIG: config, JAMES_DATA_DIR: path.join(this.dir, "data"), JAMES_HOST: "127.0.0.1", JAMES_PORT: String(this.port), JAMES_LOG_LEVEL: "error" },
      stdio: ["ignore", "inherit", "inherit"],
    });
    await expect(async () => expect((await fetch(this.url)).status).toBe(200)).toPass({ timeout: 15_000 });
  }
  async stop() {
    const c = this.child;
    this.child = null;
    if (!c || c.exitCode !== null) return;
    const gone = new Promise((r) => c.once("exit", r));
    c.kill("SIGTERM");
    await gone;
  }
  async close() {
    await this.stop();
    fs.rmSync(this.dir, { recursive: true, force: true });
  }
  async map() {
    return (await (await fetch(`${this.url}/api/v1/boat/owner`)).json()).installation;
  }
  async ops(ops: object[]) {
    const r = await fetch(`${this.url}/api/v1/boat/owner/ops`, { method: "POST", headers: { "Content-Type": "application/json", Origin: this.url }, body: JSON.stringify({ baseRevision: (await this.map()).revision, ops }) });
    expect(r.status).toBe(200);
  }
}

/** Stand-in for the Signal K Wiring plugin. Counts anything that is not a plain read. */
export class FakeWiring {
  installed = true;
  writes = 0;
  devices: Record<string, object> = {
    bat: { name: "House battery", role: "storage", purpose: "house", status: "active", location: "Under the saloon settee" },
    inv: { name: "Inverter", role: "conversion", type: "Inverter", manufacturer: "Victron", model: "Phoenix 12/800", status: "active" },
    star: { name: "Starlink", role: "consumer", type: "Satellite internet", status: "active" },
  };
  runs: Record<string, object> = {
    w1: { fromDeviceId: "bat", toDeviceId: "inv", label: "W1", conductors: [{ conductor: "positive" }, { conductor: "negative" }] },
    w2: { fromDeviceId: "inv", toDeviceId: "star", label: "W2" },
  };
  private readonly server = http.createServer((q, s) => {
    if (q.method !== "GET") this.writes++;
    const body = !this.installed ? null : q.url === "/signalk/v2/api/resources/wiringDevices" ? this.devices : q.url === "/signalk/v2/api/resources/wiringWireRuns" ? this.runs : null;
    s.writeHead(body ? 200 : 404, { "Content-Type": "application/json" }).end(JSON.stringify(body ?? {}));
  });
  async start() {
    await new Promise<void>((r) => this.server.listen(0, "127.0.0.1", r));
    return `http://127.0.0.1:${(this.server.address() as net.AddressInfo).port}`;
  }
  async close() {
    this.server.closeAllConnections();
    await new Promise((r) => this.server.close(r));
  }
}

export const nav = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
export const tile = (page: Page, kind: string) => page.locator(`[data-kind="${kind}"]`);
export const view = (page: Page, name: "Diagram" | "Plan" | "3D") => page.getByRole("radio", { name, exact: true });

/** Boat step to first diagram, the short way. Returns the number of taps. */
export async function firstMap(page: Page, base: string, kinds: string[]) {
  let taps = 0;
  const tap = async (l: Locator) => {
    await l.click();
    taps++;
  };
  await page.goto(`${base}/systems/boat`);
  await page.getByLabel("Make and model").fill("Bavaria 39");
  await tap(page.getByRole("list", { name: "Matching boats" }).getByRole("button").first());
  await tap(nav(page, "Yes, this is my boat"));
  for (const k of kinds) await tap(tile(page, k).getByRole("button").first());
  await tap(nav(page, "Show me the diagram"));
  await expect(page.getByTestId("draft-counts")).toBeVisible();
  return taps;
}

export async function noOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
}
/** Touch targets inside My Boat are at least 44 px in both directions. */
export async function bigTargets(page: Page) {
  const small = await page.evaluate(() => [...document.querySelectorAll("[data-dataset] button, [role=dialog] button, [data-dataset] select, [role=dialog] select")].flatMap((b) => {
    const r = b.getBoundingClientRect();
    return r.width && r.height && getComputedStyle(b).visibility !== "hidden" && (r.width < 43.5 || r.height < 43.5) ? [`${b.getAttribute("aria-label") ?? b.textContent} ${Math.round(r.width)}x${Math.round(r.height)}`] : [];
  }));
  expect(small).toEqual([]);
}
export async function shot(page: Page, name: string, project: string) {
  if (!process.env.SCREENSHOTS) return;
  await page.waitForTimeout(700);
  await page.screenshot({ path: `docs/interface/screenshots/boat-${name}-${project}.png` });
}
