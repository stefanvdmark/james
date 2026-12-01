import { randomBytes } from "node:crypto";
import type { ScenarioId } from "@james/shared";
import type { Config } from "../config.js";
import { ScenarioEngine, simulatorMeasurementConfig } from "../adapters/simulator/engine.js";
import type { DemoFixtures } from "../adapters/simulator/scenarios.js";
import { VesselStateStore } from "../state/store.js";
import type { ConversationTurn, VesselContext } from "../state/context.js";
import { RateLimiter } from "../http/ratelimit.js";

export class DemoCapacityError extends Error {}
export class DemoRateLimitError extends Error {}

export class DemoSession implements VesselContext {
  readonly key: string;
  readonly mode = "demo" as const;
  readonly createdAt: number;
  lastActiveAt: number;
  store!: VesselStateStore;
  engine!: ScenarioEngine;
  conversation: ConversationTurn[] = [];
  /** Real-time origin used to map wall clock to simulated time. */
  private wallStart = 0;
  private readonly changeListeners = new Set<() => void>();
  private unsubscribeStore: (() => void) | null = null;

  constructor(
    key: string,
    now: number,
    private readonly fixtures: DemoFixtures,
    private readonly config: Config,
    scenarioId: ScenarioId,
  ) {
    this.key = key;
    this.createdAt = now;
    this.lastActiveAt = now;
    this.load(scenarioId, now);
  }

  scenario = () => this.engine.scenarioState();

  /** (Re)build the session's simulated boat from the scenario baseline. */
  load(scenarioId: ScenarioId, wallNow: number): void {
    const def = this.fixtures.scenarios.get(scenarioId);
    if (!def) throw new Error(`Unknown scenario ${scenarioId}`);
    this.unsubscribeStore?.();
    let simNow = wallNow - 60 * 60_000;
    const store = new VesselStateStore({
      profile: this.fixtures.profile,
      simulated: true,
      clock: () => simNow,
      measurements: simulatorMeasurementConfig(this.config.demo.staleAfterSec),
      eventLimit: this.config.events.retentionCount,
      history: this.config.history,
    });
    // The engine drives the clock; the store reads it.
    const engine = new ScenarioEngine(def, this.fixtures.profile, store, wallNow, { onTime: (t) => (simNow = t) });
    this.store = store;
    this.engine = engine;
    this.wallStart = wallNow;
    this.conversation = [];
    this.unsubscribeStore = store.subscribe(() => {
      for (const fn of this.changeListeners) fn();
    });
  }

  advance(wallNow: number): void {
    this.engine.advanceTo(this.engine.startedAt + (wallNow - this.wallStart) + this.engine.skippedSec * 1000);
  }

  onChange(fn: () => void): () => void {
    this.changeListeners.add(fn);
    return () => this.changeListeners.delete(fn);
  }

  get listenerCount(): number {
    return this.changeListeners.size;
  }

  dispose(): void {
    this.unsubscribeStore?.();
    this.changeListeners.clear();
  }
}

export interface DemoSessionManagerOptions {
  config: Config;
  fixtures: DemoFixtures;
  clock?: () => number;
  tokenGen?: () => string;
}

export class DemoSessionManager {
  private readonly sessions = new Map<string, DemoSession>();
  private readonly config: Config;
  private readonly fixtures: DemoFixtures;
  private readonly clock: () => number;
  private readonly tokenGen: () => string;
  private readonly perIp: RateLimiter;
  private tickTimer: NodeJS.Timeout | null = null;
  private sweepTimer: NodeJS.Timeout | null = null;
  readonly onExpire = new Set<(key: string) => void>();

  constructor(opts: DemoSessionManagerOptions) {
    this.config = opts.config;
    this.fixtures = opts.fixtures;
    this.clock = opts.clock ?? Date.now;
    this.tokenGen = opts.tokenGen ?? (() => randomBytes(32).toString("base64url"));
    this.perIp = new RateLimiter(opts.config.demo.sessionsPerIpPerHour, 3600_000, this.clock);
  }

  get size(): number {
    return this.sessions.size;
  }

  create(ip: string, scenarioId: ScenarioId = "shore-power-lost"): DemoSession {
    const now = this.clock();
    this.sweep();
    if (this.sessions.size >= this.config.demo.maxSessions) {
      // Evict the least recently active session if it has been idle for a while.
      const lru = [...this.sessions.values()].sort((a, b) => a.lastActiveAt - b.lastActiveAt)[0];
      if (lru && now - lru.lastActiveAt > 5 * 60_000) this.expire(lru.key);
      else throw new DemoCapacityError("The demo is at capacity. Please try again in a few minutes.");
    }
    if (!this.perIp.take(ip)) throw new DemoRateLimitError("Too many demo sessions from this address. Please try again later.");
    const key = this.tokenGen();
    const session = new DemoSession(key, now, this.fixtures, this.config, scenarioId);
    this.sessions.set(key, session);
    return session;
  }

  /** Returns a live session and marks it active, or undefined if unknown/expired. */
  get(key: string | undefined, touch = true): DemoSession | undefined {
    if (!key) return undefined;
    const s = this.sessions.get(key);
    if (!s) return undefined;
    const now = this.clock();
    if (this.isExpired(s, now)) {
      this.expire(key);
      return undefined;
    }
    if (touch) s.lastActiveAt = now;
    return s;
  }

  switchScenario(s: DemoSession, scenarioId: ScenarioId): void {
    s.load(scenarioId, this.clock());
  }

  reset(s: DemoSession): void {
    s.load(s.engine.def.id, this.clock());
  }

  tickAll(): void {
    const now = this.clock();
    for (const s of this.sessions.values()) s.advance(now);
  }

  sweep(): void {
    const now = this.clock();
    for (const [key, s] of this.sessions) {
      if (this.isExpired(s, now)) this.expire(key);
    }
    this.perIp.sweep();
  }

  /** Idle expiry plus an absolute lifetime, so an abandoned open tab cannot hold a slot forever. */
  private isExpired(s: DemoSession, now: number): boolean {
    return now - s.lastActiveAt > this.config.demo.idleMs || now - s.createdAt > this.config.demo.maxAgeMs;
  }

  private expire(key: string): void {
    const s = this.sessions.get(key);
    if (!s) return;
    this.sessions.delete(key);
    for (const fn of this.onExpire) fn(key);
    s.dispose();
  }

  start(): void {
    this.tickTimer = setInterval(() => this.tickAll(), this.config.demo.tickMs);
    this.sweepTimer = setInterval(() => this.sweep(), 60_000);
    this.tickTimer.unref();
    this.sweepTimer.unref();
  }

  stop(): void {
    if (this.tickTimer) clearInterval(this.tickTimer);
    if (this.sweepTimer) clearInterval(this.sweepTimer);
    for (const key of [...this.sessions.keys()]) this.expire(key);
  }

  /** A fresh, session-less snapshot of a scenario baseline (for the landing page preview). */
  previewContext(scenarioId: ScenarioId): VesselContext {
    const s = new DemoSession("preview", this.clock(), this.fixtures, this.config, scenarioId);
    s.dispose();
    return s;
  }
}
