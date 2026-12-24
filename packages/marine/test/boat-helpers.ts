import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { applyOps, createLocalCatalogue, emptyInstallation, type BoatTemplate, type Installation, type Op, type OpContext } from "../src/boat/index.js";

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../boat-catalogue/templates");
export const templates = fs.readdirSync(dir).map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")) as BoatTemplate);
export const catalogue = createLocalCatalogue(templates);
export const bavaria = catalogue.get("bavaria-39-cruiser-3c2h")!;
let n = 0;
export const ctx = (over: Partial<OpContext> = {}): OpContext => ({ now: "2026-12-22T10:00:00.000Z", newId: () => `id-${++n}`, template: (id, v) => catalogue.get(id, v), ...over });
export const empty = (): Installation => emptyInstallation({ id: "boat-1", name: "Test", dataset: "owner", now: "2026-12-22T09:00:00.000Z" });
export const build = (...ops: Op[]): Installation => applyOps(empty(), ops, ctx());
export const useBavaria: Op = { op: "chooseTemplate", template: { id: bavaria.id, version: 1 } };
export const find = (i: Installation, kind: string, from: string | null, to: string) => i.connections.find((c) => c.kind === kind && c.from === from && c.to === to);
