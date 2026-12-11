import { DemoSimulator, METRICS, type Binding, type DemoScenario } from "@james/marine";
import { DataHub } from "./hub.js";

const TICK_MS = 500;

/**
 * Demo feeds: one isolated DataHub per scenario, created on first use and
 * paused when no browser is watching. Demo hubs are never connected to the
 * live adapters, and the simulator has no way to write upstream.
 */
export class DemoFeeds {
  private feeds = new Map<DemoScenario, { hub: DataHub; sim: DemoSimulator; timer: NodeJS.Timeout | null; idleSince: number | null }>();
  private sweeper: NodeJS.Timeout;

  constructor(private readonly clock: () => number = Date.now) {
    this.sweeper = setInterval(() => this.sweep(), 10_000);
    this.sweeper.unref?.();
  }

  static bindings(): Record<string, Binding> {
    const b: Record<string, Binding> = {};
    for (const m of METRICS) b[m.id] = { source: "demo", ref: `demo:${m.id}`, staleAfterSec: m.staleAfterSec };
    return b;
  }

  hub(scenario: DemoScenario): DataHub {
    let f = this.feeds.get(scenario);
    if (!f) {
      const hub = new DataHub("demo", DemoFeeds.bindings(), { clock: this.clock, scenario });
      const sim = new DemoSimulator(scenario, this.clock());
      // Warm up so the boat is already moving and the battery has history.
      for (let i = 0; i < 120; i++) sim.step(0.5);
      hub.setSource({ id: "demo", label: "Demo simulator", state: "connected", lastMessageAt: this.clock(), detail: "Simulated data — not from the boat." });
      f = { hub, sim, timer: null, idleSince: null };
      this.feeds.set(scenario, f);
      // The simulator's clock follows wall time from now on.
      sim.startWallMs = this.clock() - sim.t * 1000;
      hub.ingest("demo", sim.samples(true));
      hub.flush();
    }
    if (!f.timer) {
      const feed = f;
      feed.timer = setInterval(() => {
        feed.sim.step(TICK_MS / 1000);
        feed.hub.ingest("demo", feed.sim.samples());
      }, TICK_MS);
      feed.timer.unref?.();
    }
    f.idleSince = null;
    return f.hub;
  }

  /** Pause simulators nobody is watching. */
  sweep(): void {
    for (const [id, f] of this.feeds) {
      if (f.hub.listenerCount > 0) {
        f.idleSince = null;
        continue;
      }
      f.idleSince ??= this.clock();
      if (this.clock() - f.idleSince > 30_000) {
        if (f.timer) clearInterval(f.timer);
        f.hub.stop();
        this.feeds.delete(id);
      }
    }
  }

  get active(): number {
    return [...this.feeds.values()].filter((f) => f.timer).length;
  }

  stop(): void {
    clearInterval(this.sweeper);
    for (const f of this.feeds.values()) {
      if (f.timer) clearInterval(f.timer);
      f.hub.stop();
    }
    this.feeds.clear();
  }
}
