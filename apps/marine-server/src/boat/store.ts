import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import {
  applyOps,
  demoInstallation,
  describeOp,
  diffInstallation,
  emptyInstallation,
  undoChange,
  type CatalogueProvider,
  type ChangeEntry,
  type EvidenceSource,
  type Installation,
  type Op,
  type OpContext,
} from "@james/marine/boat";
import { HistorySchema, InstallationSchema } from "@james/marine/boat-schema";
import type { Logger } from "../adapters/common.js";
import { writeJsonAtomic } from "../persist.js";

export type Dataset = "owner" | "demo";
const MAX_HISTORY = 200;

export class RevisionConflict extends Error {
  constructor(readonly installation: Installation) {
    super("The map was changed on another device.");
  }
}
export class StoreUnavailable extends Error {}

interface FileState {
  installation: Installation;
  history: ChangeEntry[];
}

/**
 * The vessel model: one JSON file per dataset in JAMES_DATA_DIR/boat. The owner's
 * boat and the example boat never share a file. Every change needs the revision it
 * was based on, so two devices cannot overwrite each other unnoticed.
 */
export class BoatStore {
  private readonly dir: string;
  private readonly state = new Map<Dataset, FileState>();

  constructor(
    dataDir: string,
    private readonly vesselName: string,
    private readonly catalogue: CatalogueProvider,
    private readonly log: Logger,
    private readonly clock: () => number = Date.now,
  ) {
    this.dir = path.join(dataDir, "boat");
  }

  context(source: EvidenceSource = "owner", note: string | null = null): OpContext {
    return { now: new Date(this.clock()).toISOString(), newId: () => randomUUID(), template: (id, version) => this.catalogue.get(id, version), source, note };
  }

  private file(ds: Dataset): string {
    return path.join(this.dir, `${ds}.json`);
  }

  private load(ds: Dataset): FileState {
    const cached = this.state.get(ds);
    if (cached) return cached;
    const file = this.file(ds);
    let raw: string | null = null;
    try {
      raw = fs.readFileSync(file, "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw new StoreUnavailable("James cannot read the saved map.");
    }
    let s: FileState | null = null;
    if (raw !== null) {
      try {
        const j = JSON.parse(raw) as { installation: unknown; history: unknown };
        const history = HistorySchema.safeParse(j.history);
        s = { installation: InstallationSchema.parse(j.installation), history: history.success ? history.data : [] };
      } catch (e) {
        this.log.warn({ area: "boat", file, error: (e as Error).message.slice(0, 400) }, "Saved boat map is not readable");
        if (ds === "owner") {
          // Never start over on top of the owner's data: leave the file alone and say so.
          throw new StoreUnavailable("The saved map could not be read. It has been left untouched. See “Recovering the map” in MY-BOAT.md.");
        }
      }
    }
    if (!s) {
      const ctx = this.context();
      const installation = ds === "demo" ? demoInstallation(ctx) : emptyInstallation({ id: randomUUID(), name: this.vesselName, dataset: "owner", now: ctx.now });
      s = { installation, history: [] };
    }
    this.state.set(ds, s);
    return s;
  }

  get(ds: Dataset): Installation {
    return this.load(ds).installation;
  }
  history(ds: Dataset): Omit<ChangeEntry, "diffs">[] {
    return this.load(ds).history.map(({ diffs: _diffs, ...h }) => h);
  }

  /** Validates, writes and only then replaces the state in memory. */
  private commit(ds: Dataset, before: FileState, next: Installation, summary: string, client: string | null, undoes?: string): Installation {
    const diffs = diffInstallation(before.installation, next);
    const installation: Installation = { ...next, revision: before.installation.revision + 1, updatedAt: new Date(this.clock()).toISOString() };
    const checked = InstallationSchema.safeParse(installation);
    if (!checked.success) throw new Error(`Refused to save an invalid map: ${checked.error.issues[0]?.path.join(".")} ${checked.error.issues[0]?.message}`);
    let history = undoes ? before.history.map((h) => (h.id === undoes ? { ...h, undone: true } : h)) : before.history;
    if (diffs.length) history = [{ id: randomUUID(), at: installation.updatedAt, revision: installation.revision, summary: summary.slice(0, 900), client, diffs, undone: Boolean(undoes) }, ...history].slice(0, MAX_HISTORY);
    const s = { installation, history };
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o750 });
    writeJsonAtomic(this.file(ds), { version: 1, ...s });
    this.state.set(ds, s);
    return installation;
  }

  private expect(ds: Dataset, baseRevision: number): FileState {
    const s = this.load(ds);
    if (s.installation.revision !== baseRevision) throw new RevisionConflict(s.installation);
    return s;
  }

  apply(ds: Dataset, baseRevision: number, ops: Op[], o: { source?: EvidenceSource; client?: string | null } = {}): Installation {
    const s = this.expect(ds, baseRevision);
    const next = applyOps(s.installation, ops, this.context(o.source));
    const t = next.template ? this.catalogue.get(next.template.id, next.template.version) : null;
    // Names of new items exist only afterwards, names of removed ones only before.
    const lines = ops.map((op) => describeOp(op.op === "removeDevice" || op.op === "disconnect" ? s.installation : next, op, t)).filter((x): x is string => Boolean(x));
    return this.commit(ds, s, next, lines.length > 3 ? `${lines.slice(0, 3).join("; ")} and ${lines.length - 3} more` : lines.join("; ") || "Change", o.client ?? null);
  }

  /** For changes that are not operations, such as an import. */
  update(ds: Dataset, baseRevision: number, summary: string, f: (inst: Installation, ctx: OpContext) => Installation, client: string | null = null): Installation {
    const s = this.expect(ds, baseRevision);
    return this.commit(ds, s, f(s.installation, this.context()), summary, client);
  }

  undo(ds: Dataset, baseRevision: number, changeId: string | null, client: string | null): { installation: Installation; undid: string } | null {
    const s = this.expect(ds, baseRevision);
    const entry = changeId ? s.history.find((h) => h.id === changeId) : s.history.find((h) => !h.undone);
    if (!entry) return null;
    const next = undoChange(s.installation, entry, this.context());
    return { installation: this.commit(ds, s, next, `Undid: ${entry.summary}`, client, entry.id), undid: entry.summary };
  }

  /** Start again with an empty map. The previous file is kept beside it. */
  reset(ds: Dataset, baseRevision: number): Installation {
    const before = this.expect(ds, baseRevision).installation;
    const file = this.file(ds);
    if (ds === "owner" && fs.existsSync(file)) fs.copyFileSync(file, path.join(this.dir, `owner.${new Date(this.clock()).toISOString().replace(/[:.]/g, "-")}.bak.json`));
    const ctx = this.context();
    const fresh = ds === "demo" ? demoInstallation(ctx) : emptyInstallation({ id: randomUUID(), name: this.vesselName, dataset: "owner", now: ctx.now });
    // The revision keeps counting, so a device that still shows the old map gets a conflict.
    const installation = { ...fresh, revision: before.revision + 1 };
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o750 });
    writeJsonAtomic(file, { version: 1, installation, history: [] });
    this.state.set(ds, { installation, history: [] });
    return installation;
  }
}
