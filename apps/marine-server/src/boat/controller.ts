import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { createLocalCatalogue, offlineTell, OpError, applyImport, previewImport, UndoConflict, type CatalogueProvider, type ImportDecision, type TellProvider, type WiringSnapshot } from "@james/marine/boat";
import { OpsRequestSchema } from "@james/marine/boat-schema";
import { loadTemplates } from "@james/boat-catalogue/load";
import type { Logger } from "../adapters/common.js";
import { BoatStore, RevisionConflict, StoreUnavailable, type Dataset } from "./store.js";
import { WiringClient, WiringUnavailable } from "./wiring.js";

export interface BoatReply {
  status: number;
  body: unknown;
}
const ok = (body: unknown): BoatReply => ({ status: 200, body });
const fail = (status: number, error: string, message: string, extra: object = {}): BoatReply => ({ status, body: { error, message, ...extra } });

const Base = z.object({ baseRevision: z.number().int().min(0), client: z.string().max(40).optional() });
const UndoBody = Base.extend({ changeId: z.string().max(80).nullable().optional() });
const ImportBody = Base.extend({ snapshot: z.string().max(80), decisions: z.record(z.string().max(260), z.string().regex(/^(add|skip|same:[A-Za-z0-9_:.-]{1,200})$/)).default({}) });
const ResetBody = Base.extend({ confirm: z.literal(true) });
const TellBody = z.object({ text: z.string().max(500), choices: z.record(z.string().max(200), z.string().max(200)).optional() });

/** Templates sit next to the bundled server; in development they come from the workspace. */
export function catalogueDir(here = path.dirname(new URL(import.meta.url).pathname)): string {
  const candidates = [process.env.JAMES_CATALOGUE_DIR, path.join(here, "catalogue"), path.resolve(here, "../../../../packages/boat-catalogue/templates")];
  return candidates.find((d): d is string => Boolean(d && fs.existsSync(d))) ?? path.join(here, "catalogue");
}

/** Everything behind /api/v1/boat. Exists only with experiments.boatModel. */
export class BoatController {
  readonly store: BoatStore;
  readonly catalogue: CatalogueProvider;
  private readonly wiring: WiringClient | null;
  private readonly tell: TellProvider;
  /** Snapshots shown in a preview, so that what is applied is what the owner saw. */
  private readonly snapshots = new Map<string, WiringSnapshot>();

  constructor(
    private readonly o: { dataDir: string; vesselName: string; signalk: { enabled: boolean; url: string; token: string | null }; demo: boolean; log: Logger; clock?: () => number; catalogue?: CatalogueProvider; tell?: TellProvider },
  ) {
    if (o.catalogue) this.catalogue = o.catalogue;
    else {
      const { templates, problems } = loadTemplates(catalogueDir());
      for (const p of problems) o.log.warn({ area: "boat" }, `Boat catalogue: ${p}`);
      this.catalogue = createLocalCatalogue(templates);
    }
    this.store = new BoatStore(o.dataDir, o.vesselName, this.catalogue, o.log, o.clock);
    this.wiring = o.signalk.enabled ? new WiringClient({ url: o.signalk.url, token: o.signalk.token, clock: o.clock }) : null;
    this.tell = o.tell ?? offlineTell;
  }

  /** `p` is the path after /api/v1/boat. */
  async handle(method: string, p: string, query: URLSearchParams, readBody: () => Promise<unknown>): Promise<BoatReply> {
    try {
      return await this.route(method, p, query, readBody);
    } catch (e) {
      if (e instanceof RevisionConflict) return fail(409, "conflict", "The map was changed on another device. You now see the latest version.", { installation: e.installation });
      if (e instanceof UndoConflict) return fail(409, "undo_conflict", e.message);
      if (e instanceof OpError) return fail(422, "not_possible", e.message);
      if (e instanceof StoreUnavailable) return fail(503, "store_unavailable", e.message);
      if (e instanceof WiringUnavailable) return ok({ available: false, problem: e.problem, message: e.message });
      if (e instanceof z.ZodError) return fail(400, "bad_request", `${e.issues[0]?.path.join(".") || "request"}: ${e.issues[0]?.message}`);
      throw e;
    }
  }

  private async route(method: string, p: string, query: URLSearchParams, readBody: () => Promise<unknown>): Promise<BoatReply> {
    if (p === "/catalogue" && method === "GET") {
      const year = Number(query.get("year"));
      return ok({ matches: this.catalogue.search((query.get("q") ?? "").slice(0, 120), Number.isInteger(year) && year > 1900 ? year : null) });
    }
    if (p === "/catalogue/generic" && method === "GET") {
      const t = this.catalogue.generic();
      return t ? ok(t) : fail(404, "not_found", "There is no general outline.");
    }
    const tm = /^\/catalogue\/([a-z0-9-]{1,80})\/(\d{1,4}|latest)$/.exec(p);
    if (tm && method === "GET") {
      const t = this.catalogue.get(tm[1]!, tm[2] === "latest" ? undefined : Number(tm[2]));
      return t ? ok(t) : fail(404, "not_found", "That boat drawing is not in the catalogue.");
    }

    const m = /^\/(owner|demo)(\/[a-z/]+)?$/.exec(p);
    if (!m || (m[1] === "demo" && !this.o.demo)) return fail(404, "not_found", "Not found.");
    const ds = m[1] as Dataset;
    const action = `${method} ${m[2] ?? ""}`;
    switch (action) {
      case "GET ":
        return ok({ installation: this.store.get(ds), history: this.store.history(ds).slice(0, 50), tell: { label: this.tell.label, sendsDataOffBoat: this.tell.sendsDataOffBoat }, wiring: ds === "owner" && Boolean(this.wiring) });
      case "GET /revision":
        return ok({ revision: this.store.get(ds).revision });
      case "POST /ops": {
        const b = OpsRequestSchema.parse(await readBody());
        return ok({ installation: this.store.apply(ds, b.baseRevision, b.ops, { source: b.source, client: b.client ?? null }), history: this.store.history(ds).slice(0, 50) });
      }
      case "POST /undo": {
        const b = UndoBody.parse(await readBody());
        const r = this.store.undo(ds, b.baseRevision, b.changeId ?? null, b.client ?? null);
        return r ? ok({ ...r, history: this.store.history(ds).slice(0, 50) }) : fail(422, "nothing_to_undo", "There is nothing to undo.");
      }
      case "POST /reset": {
        const b = ResetBody.parse(await readBody());
        return ok({ installation: this.store.reset(ds, b.baseRevision), history: [] });
      }
      case "POST /tell": {
        const b = TellBody.parse(await readBody());
        const inst = this.store.get(ds);
        const template = inst.template ? this.catalogue.get(inst.template.id, inst.template.version) : null;
        return ok(await this.tell.propose(b, { installation: inst, template, newId: () => randomUUID() }));
      }
      case "POST /import/preview": {
        if (ds === "demo" || !this.wiring) throw new WiringUnavailable("not_configured", "Signal K is not connected to this map.");
        const snapshot = await this.wiring.snapshot();
        const id = randomUUID();
        this.snapshots.set(id, snapshot);
        while (this.snapshots.size > 4) this.snapshots.delete(this.snapshots.keys().next().value!);
        return ok({ available: true, snapshot: id, preview: previewImport(this.store.get(ds), snapshot) });
      }
      case "POST /import/apply": {
        const b = ImportBody.parse(await readBody());
        const snapshot = this.snapshots.get(b.snapshot);
        if (ds === "demo" || !snapshot) return fail(410, "expired", "This preview is out of date. Refresh the list first.");
        const installation = this.store.update(ds, b.baseRevision, "Imported from Signal K Wiring", (i, ctx) => applyImport(i, snapshot, b.decisions as Record<string, ImportDecision>, ctx), b.client ?? null);
        return ok({ installation, history: this.store.history(ds).slice(0, 50) });
      }
    }
    return fail(404, "not_found", "Not found.");
  }
}
