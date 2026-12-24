import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createLocalCatalogue } from "@james/marine/boat";
import { draftFromSpecs, importTemplate, ingest, readCandidates, type CatalogueDirs, type Source } from "../src/ingest.js";
import { loadTemplates } from "../src/load.js";
import { checkUrl, fetchBounded, isPublicAddress, robotsAllows } from "../src/net.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const shipped = path.resolve(here, "../templates");
const page = path.join(here, "fixtures/page.html");
const sources: Source[] = [{ host: "boats.example", attribution: "Example Boats", reuse: "reference-only" }];
let dirs: CatalogueDirs;
let server: http.Server | null = null;
beforeEach(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "catalogue-"));
  dirs = { templates: path.join(tmp, "templates"), candidates: path.join(tmp, "candidates") };
  fs.cpSync(shipped, dirs.templates, { recursive: true });
});
afterEach(() => void server?.close());

async function site(handler: http.RequestListener, resolve = async (_h: string) => ["93.184.216.34"]) {
  server = http.createServer(handler);
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
  return { testing: { resolve, connectTo: { host: "127.0.0.1", port: (server.address() as AddressInfo).port } } };
}

describe("ingestion", () => {
  it("looks in the catalogue first", async () => {
    const r = await ingest({ model: "Bavaria 39 Cruiser", file: page }, dirs, sources);
    expect(r.stopped).toMatch(/already has this model/);
    expect(readCandidates(dirs.candidates)).toEqual([]);
  });
  it("records candidates from one page as unreviewed references and deduplicates", async () => {
    const seen: string[] = [];
    const net = await site((q, s) => {
      seen.push(q.url!);
      if (q.url === "/robots.txt") return void s.writeHead(404).end();
      s.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(fs.readFileSync(page));
    });
    const req = { model: "Example 40", variant: "3 cabins", url: "https://boats.example/example-40" };
    const r = await ingest(req, dirs, sources, net);
    expect(r.added.map((c) => [c.view, new URL(c.sourceUrl).pathname]).sort()).toEqual([["3d", "/models/example40.glb"], ["plan", "/img/interior-plan.png"], ["plan-and-profile", "/files/example-40-layout.pdf"]]);
    for (const c of r.added) expect(c).toMatchObject({ reviewStatus: "needs-review", reusePermission: "reference-only", attribution: "Example Boats", foundOn: "https://boats.example/example-40" });
    expect(seen).toEqual(["/robots.txt", "/example-40"]);
    const again = await ingest(req, dirs, sources, net);
    expect(again.added).toEqual([]);
    expect(readCandidates(dirs.candidates)).toHaveLength(3);
  });
  it("stores a checksum for a file and recognises the same file under another address", async () => {
    const net = await site((q, s) => (q.url === "/robots.txt" ? s.writeHead(404).end() : s.writeHead(200, { "content-type": "application/pdf" }).end("%PDF-1.4 x")));
    const a = await ingest({ model: "Example 40", url: "https://boats.example/a.pdf" }, dirs, sources, net);
    expect(a.added[0]!.sha256).toMatch(/^[0-9a-f]{64}$/);
    const b = await ingest({ model: "Example 40", url: "https://boats.example/b.pdf" }, dirs, sources, net);
    expect(b).toMatchObject({ added: [], duplicates: 1 });
  });
  it("respects robots.txt", async () => {
    const net = await site((q, s) => s.writeHead(200, { "content-type": "text/plain" }).end(q.url === "/robots.txt" ? "User-agent: *\nDisallow: /private" : "x"));
    await expect(ingest({ model: "Example 40", url: "https://boats.example/private/plan" }, dirs, sources, net)).rejects.toThrow(/robots/);
    expect(robotsAllows("User-agent: other\nDisallow: /\n\nUser-agent: *\nDisallow: /a\nAllow: /a/b", "/a/b/c")).toBe(true);
    expect(robotsAllows("User-agent: *\nDisallow: /*.pdf$", "/x.pdf")).toBe(false);
  });
  it("blocks other hosts, private networks, unsafe redirects and large files", async () => {
    expect(() => checkUrl("https://evil.example/", ["boats.example"])).toThrow(/not on the list/);
    expect(() => checkUrl("http://boats.example/", ["boats.example"])).toThrow(/https/);
    expect(() => checkUrl("https://127.0.0.1/", ["127.0.0.1"])).toThrow(/IP address/);
    expect(() => checkUrl("https://u:p@boats.example/", ["boats.example"])).toThrow();
    for (const ip of ["10.1.2.3", "127.0.0.1", "169.254.169.254", "192.168.1.1", "100.64.0.1", "::1", "fd00::1", "fe80::1", "::ffff:10.0.0.1", "::ffff:a00:1", "2002:a00:1::"]) expect(isPublicAddress(ip), ip).toBe(false);
    expect(isPublicAddress("93.184.216.34") && isPublicAddress("2606:2800:220:1::1")).toBe(true);

    const allowedHosts = ["boats.example"];
    const priv = await site((_q, s) => void s.end("secret"), async () => ["10.0.0.5"]);
    await expect(fetchBounded("https://boats.example/", { ...priv, allowedHosts })).rejects.toThrow(/private/);
    server!.close();
    const redirect = await site((q, s) => void s.writeHead(302, { location: q.url === "/loop" ? "/loop" : "http://169.254.169.254/latest" }).end());
    await expect(fetchBounded("https://boats.example/", { ...redirect, allowedHosts })).rejects.toThrow(/IP address/);
    await expect(fetchBounded("https://boats.example/loop", { ...redirect, allowedHosts })).rejects.toThrow(/redirects/);
    server!.close();
    const big = await site((_q, s) => void s.end(Buffer.alloc(5000)));
    await expect(fetchBounded("https://boats.example/", { ...big, allowedHosts, maxBytes: 1000 })).rejects.toThrow(/larger/);
  });
});

describe("reviewed templates", () => {
  const variant = (over: object, review: object = {}) => {
    const t = JSON.parse(fs.readFileSync(path.join(shipped, "generic-sailing-yacht.v1.json"), "utf8"));
    const f = path.join(path.dirname(dirs.templates), "in.json");
    fs.writeFileSync(f, JSON.stringify({ ...t, id: "example-40", model: "Example 40", generic: false, ...over, review: { ...t.review, ...review } }));
    return f;
  };
  it("adds an approved template, which is then found offline", () => {
    importTemplate(variant({}), dirs);
    expect(createLocalCatalogue(loadTemplates(dirs.templates).templates).search("example 40")[0]).toMatchObject({ certainty: "exact", template: { version: 1 } });
    expect(() => importTemplate(variant({}), dirs)).toThrow(/already exists/);
    importTemplate(variant({ version: 2 }), dirs);
    const c = createLocalCatalogue(loadTemplates(dirs.templates).templates);
    expect(c.get("example-40")!.version).toBe(2);
    expect(c.get("example-40", 1)!.version).toBe(1);
  });
  it("never loads or accepts unreviewed content", () => {
    const f = variant({}, { status: "needs-review" });
    expect(() => importTemplate(f, dirs)).toThrow(/not been approved/);
    fs.copyFileSync(f, path.join(dirs.templates, "sneaked-in.json"));
    const { templates, problems } = loadTemplates(dirs.templates);
    expect(templates.some((t) => t.id === "example-40")).toBe(false);
    expect(problems[0]).toMatch(/not approved/);
    expect(() => importTemplate(variant({}, { by: null }), dirs)).toThrow(/reviewer/);
  });
});

describe("specifications", () => {
  const example = path.resolve(here, "../specs/example.json");
  const write = (change: object) => {
    const f = path.join(path.dirname(dirs.templates), "specs.json");
    fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(example, "utf8")), ...change }));
    return f;
  };
  it("turns main dimensions into a draft that cannot ship unreviewed", () => {
    const t = draftFromSpecs(example, dirs, sources);
    expect(t).toMatchObject({ id: "example-40", dimensions: { length: 12.2, beam: 3.95, draft: 2 }, fixtures: [], review: { status: "needs-review" }, generic: false });
    expect(Math.max(...t.hull.stations.map((s) => s.halfBeam)) * 2).toBeCloseTo(3.95, 1);
    expect(t.hull.keel!.depth).toBe(-2);
    expect(t.rig!.boom.endX).toBeCloseTo(t.hull.mastX! - 4.9, 1);
    const f = path.join(path.dirname(dirs.templates), "draft.json");
    fs.writeFileSync(f, JSON.stringify(t));
    expect(() => importTemplate(f, dirs)).toThrow(/not been approved/);
  });
  it("reads feet and works without rig, waterline or draft", () => {
    const t = draftFromSpecs(write({ units: "ft", loa: 40, beam: 13, lwl: null, draft: null, rig: null }), dirs, sources);
    expect(t.dimensions).toEqual({ length: 12.19, beam: 3.96, draft: null });
    expect(t.rig).toBeNull();
  });
  it("refuses impossible figures and a licence nobody recorded", () => {
    expect(() => draftFromSpecs(write({ beam: 14 }), dirs, sources)).toThrow(/do not fit/);
    expect(() => draftFromSpecs(write({ source: { name: "X", url: "https://boats.example/x", obtained: "licensed", at: "2026-12-24" } }), dirs, sources)).toThrow(/No permission/);
  });
  it("never contacts a source that forbids automated reading", async () => {
    const shippedSources = JSON.parse(fs.readFileSync(path.resolve(here, "../sources.json"), "utf8")) as Source[];
    let calls = 0;
    const net = await site((_q, s) => void (calls++, s.writeHead(200).end()));
    await expect(ingest({ model: "Example 40", url: "https://sailboatdata.com/sailboat/example-40/" }, dirs, shippedSources, net)).rejects.toThrow(/does not allow automated reading/);
    expect(calls).toBe(0);
  });
});
