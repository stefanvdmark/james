import fs from "node:fs";
import path from "node:path";
import { DEFAULT_LAYOUTS, VESSEL_MODES, type Layout, type VesselMode, type VesselModeState } from "@james/marine";
import { LayoutSchema } from "@james/marine/schema";

/** Write a JSON file atomically (temp file + rename) with restrictive permissions. */
export function writeJsonAtomic(file: string, data: unknown, mode = 0o640): void {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", { mode });
  fs.renameSync(tmp, file);
}

function readJson(file: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return undefined;
  }
}

/**
 * Server-side state: vessel operating mode and dashboard layouts, as small JSON
 * files in the data directory. No database. Changing the vessel mode only
 * records it — it never controls equipment or alarms.
 */
export class StateStore {
  private modeFile: string;
  private layoutFile: string;
  private modeState: VesselModeState;
  private layouts: Record<"helm" | "overview", Layout>;

  constructor(dataDir: string, private readonly clock: () => number = Date.now) {
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o750 });
    this.modeFile = path.join(dataDir, "vessel-mode.json");
    this.layoutFile = path.join(dataDir, "layouts.json");
    const m = readJson(this.modeFile) as Partial<VesselModeState> | undefined;
    this.modeState =
      m && typeof m.mode === "string" && (VESSEL_MODES as readonly string[]).includes(m.mode)
        ? { mode: m.mode, changedAt: m.changedAt ?? null, history: Array.isArray(m.history) ? m.history.slice(0, 50) : [] }
        : { mode: "harbour", changedAt: null, history: [] };
    const l = readJson(this.layoutFile) as { version?: number; layouts?: Record<string, unknown> } | undefined;
    this.layouts = { ...DEFAULT_LAYOUTS };
    for (const kind of ["helm", "overview"] as const) {
      const parsed = LayoutSchema.safeParse(l?.layouts?.[kind]);
      if (parsed.success) this.layouts[kind] = parsed.data as Layout;
    }
  }

  get mode(): VesselModeState {
    return this.modeState;
  }

  setMode(mode: VesselMode): VesselModeState {
    if (mode === this.modeState.mode) return this.modeState;
    const at = new Date(this.clock()).toISOString();
    this.modeState = {
      mode,
      changedAt: at,
      history: [{ mode, from: this.modeState.mode, at }, ...this.modeState.history].slice(0, 50),
    };
    writeJsonAtomic(this.modeFile, this.modeState);
    return this.modeState;
  }

  layout(kind: "helm" | "overview"): Layout {
    return this.layouts[kind];
  }

  saveLayout(raw: unknown): Layout {
    const parsed = LayoutSchema.parse(raw) as Layout;
    const layout = { ...parsed, updatedAt: new Date(this.clock()).toISOString() };
    this.layouts[layout.kind] = layout;
    writeJsonAtomic(this.layoutFile, { version: 1, layouts: this.layouts });
    return layout;
  }

  resetLayout(kind: "helm" | "overview"): Layout {
    this.layouts[kind] = DEFAULT_LAYOUTS[kind];
    writeJsonAtomic(this.layoutFile, { version: 1, layouts: this.layouts });
    return this.layouts[kind];
  }
}
