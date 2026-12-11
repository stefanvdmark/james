import {
  acceptSample,
  toWire,
  type Binding,
  type DataPoint,
  type Feed,
  type Sample,
  type SourceId,
  type SourceStatus,
  type StreamMessage,
  type WirePoint,
} from "@james/marine";

export type HubListener = (msg: StreamMessage) => void;

/**
 * Central data layer for one feed (live or demo). Adapters push samples in;
 * browser streams subscribe. Changes are coalesced and flushed at most every
 * `flushMs`, so a burst of upstream deltas becomes one message per client.
 *
 * Live and demo feeds are separate DataHub instances: simulated values can
 * never end up in the live hub.
 */
export class DataHub {
  readonly points = new Map<string, DataPoint>();
  readonly sources = new Map<SourceId, SourceStatus>();
  private listeners = new Set<HubListener>();
  private dirty = new Set<string>();
  private sourcesDirty = false;
  private flushTimer: NodeJS.Timeout | null = null;

  constructor(
    readonly feed: Feed,
    readonly bindings: Record<string, Binding>,
    private readonly opts: { clock?: () => number; flushMs?: number; scenario?: string } = {},
  ) {}

  get clock(): () => number {
    return this.opts.clock ?? Date.now;
  }

  get listenerCount(): number {
    return this.listeners.size;
  }

  /** Ingest samples from a source. Unmapped ids and samples from a non-authoritative source are ignored. */
  ingest(source: SourceId, samples: Sample[]): number {
    const now = this.clock();
    let accepted = 0;
    for (const s of samples) {
      const binding = this.bindings[s.id];
      if (!binding || binding.source !== source) continue;
      const next = acceptSample(this.points.get(s.id), s, source, now);
      if (!next) continue;
      this.points.set(s.id, next);
      this.dirty.add(s.id);
      accepted++;
    }
    if (accepted) this.schedule();
    return accepted;
  }

  setSource(status: SourceStatus): void {
    const prev = this.sources.get(status.id);
    this.sources.set(status.id, status);
    // lastMessageAt alone changes constantly; only push state/detail changes immediately.
    if (!prev || prev.state !== status.state || prev.detail !== status.detail || prev.version !== status.version) {
      this.sourcesDirty = true;
      this.schedule();
    }
  }

  snapshot(): StreamMessage {
    return {
      type: "snapshot",
      feed: this.feed,
      scenario: this.opts.scenario,
      serverTime: this.clock(),
      bindings: this.bindings,
      sources: [...this.sources.values()],
      points: [...this.points.values()].map(toWire),
    };
  }

  subscribe(fn: HubListener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private schedule(): void {
    if (this.flushTimer) return;
    const ms = this.opts.flushMs ?? 250;
    if (ms <= 0) return this.flush();
    this.flushTimer = setTimeout(() => this.flush(), ms);
    this.flushTimer.unref?.();
  }

  flush(): void {
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = null;
    if (!this.dirty.size && !this.sourcesDirty) return;
    const points: WirePoint[] = [];
    for (const id of this.dirty) {
      const p = this.points.get(id);
      if (p) points.push(toWire(p));
    }
    const msg: StreamMessage = { type: "delta", serverTime: this.clock(), points };
    if (this.sourcesDirty) msg.sources = [...this.sources.values()];
    this.dirty.clear();
    this.sourcesDirty = false;
    for (const fn of this.listeners) fn(msg);
  }

  stop(): void {
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = null;
    this.listeners.clear();
  }
}
