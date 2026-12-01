import fs from "node:fs";
import { VesselEventSchema, VesselProfileSchema, type VesselEvent, type VesselProfile } from "@james/shared";
import type { Config } from "../config.js";
import type { Db } from "../db/database.js";
import { HomeAssistantAdapter } from "../adapters/homeassistant.js";
import { loadMapping, measurementConfigFromMapping, parseMapping, type Mapping } from "../adapters/mapping.js";
import { SignalKAdapter } from "../adapters/signalk.js";
import type { AdapterLogger, SourceAdapter } from "../adapters/types.js";
import { VesselStateStore } from "../state/store.js";
import type { ConversationTurn, VesselContext } from "../state/context.js";

export function loadVesselProfile(file: string): VesselProfile {
  return VesselProfileSchema.parse(JSON.parse(fs.readFileSync(file, "utf8")));
}

/**
 * The real boat. One shared store fed by the read-only adapters. Never falls back
 * to simulated data: if no adapter is configured, readings are simply missing.
 */
export class OnboardRuntime {
  readonly store: VesselStateStore;
  readonly adapters: SourceAdapter[] = [];
  readonly mapping: Mapping;
  private readonly contexts = new Map<string, VesselContext>();
  private tickTimer: NodeJS.Timeout | null = null;
  private pruneTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly config: Config,
    private readonly db: Db,
    logger: AdapterLogger,
    opts: { profile?: VesselProfile; mapping?: Mapping; clock?: () => number } = {},
  ) {
    const profile = opts.profile ?? loadVesselProfile(config.onboard.vesselProfileFile!);
    this.mapping = opts.mapping ?? (config.onboard.mappingFile ? loadMapping(config.onboard.mappingFile) : parseMapping({}));
    const insert = db.prepare("INSERT OR IGNORE INTO onboard_events (id, ts, body) VALUES (?, ?, ?)");
    this.store = new VesselStateStore({
      profile,
      simulated: false,
      clock: opts.clock ?? Date.now,
      measurements: measurementConfigFromMapping(this.mapping),
      eventLimit: config.events.retentionCount,
      history: config.history,
      onEvent: (e) => insert.run(e.id, e.ts, JSON.stringify(e)),
    });
    this.store.restoreEvents(this.loadEvents());

    const hasSk = Object.keys(this.mapping.signalk.measurements).length > 0 || this.mapping.signalk.notifications.length > 0;
    if (config.onboard.signalkUrl && hasSk) {
      this.adapters.push(
        new SignalKAdapter({
          url: config.onboard.signalkUrl,
          token: config.onboard.signalkToken,
          mapping: this.mapping.signalk,
          sink: this.store,
          logger,
        }),
      );
    }
    if (config.onboard.haUrl && config.onboard.haToken && Object.keys(this.mapping.homeassistant.measurements).length > 0) {
      this.adapters.push(
        new HomeAssistantAdapter({
          url: config.onboard.haUrl,
          token: config.onboard.haToken,
          mapping: this.mapping.homeassistant,
          sink: this.store,
          logger,
        }),
      );
    }
  }

  private loadEvents(): VesselEvent[] {
    const rows = this.db
      .prepare("SELECT body FROM onboard_events ORDER BY ts DESC LIMIT ?")
      .all(this.config.events.retentionCount) as { body: string }[];
    const out: VesselEvent[] = [];
    for (const r of rows.reverse()) {
      const parsed = VesselEventSchema.safeParse(JSON.parse(r.body));
      if (parsed.success) out.push(parsed.data);
    }
    return out;
  }

  /** Apply the bounded event retention policy (age and count). */
  pruneEvents(): void {
    const cutoff = new Date(Date.now() - this.config.events.retentionDays * 86_400_000).toISOString();
    this.db.prepare("DELETE FROM onboard_events WHERE ts < ?").run(cutoff);
    this.db
      .prepare("DELETE FROM onboard_events WHERE id NOT IN (SELECT id FROM onboard_events ORDER BY ts DESC LIMIT ?)")
      .run(this.config.events.retentionCount);
  }

  /** Each signed-in browser gets its own assistant conversation over the shared boat state. */
  contextFor(authKey: string): VesselContext {
    let ctx = this.contexts.get(authKey);
    if (!ctx) {
      const conversation: ConversationTurn[] = [];
      ctx = { key: authKey, mode: "onboard", store: this.store, scenario: () => null, conversation };
      this.contexts.set(authKey, ctx);
      if (this.contexts.size > 50) this.contexts.delete(this.contexts.keys().next().value!);
    }
    return ctx;
  }

  start(): void {
    for (const a of this.adapters) a.start();
    this.tickTimer = setInterval(() => {
      // Refresh liveness (receipt time of the last message) for the health view.
      for (const a of this.adapters) this.store.setConnection(a.health());
      this.store.tick();
    }, 1000);
    this.tickTimer.unref();
    this.pruneEvents();
    this.pruneTimer = setInterval(() => this.pruneEvents(), 3600_000);
    this.pruneTimer.unref();
  }

  async stop(): Promise<void> {
    if (this.tickTimer) clearInterval(this.tickTimer);
    if (this.pruneTimer) clearInterval(this.pruneTimer);
    await Promise.all(this.adapters.map((a) => a.stop()));
  }
}
