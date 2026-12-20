import fs from "node:fs";
import path from "node:path";
import type { JamesEvent } from "@james/marine";
import { silentLogger, type Logger } from "../adapters/common.js";

export interface EventStoreOptions {
  maxEvents: number;
  maxAgeDays: number;
  clock?: () => number;
  log?: Logger;
}

/**
 * Persistent event and notification history.
 *
 * Storage is an append-only JSON-lines journal (`events.jsonl`): every change
 * to an event appends one line with the event's full state; on load the last
 * line per id wins. A torn last line after a power cut is ignored. The journal
 * is rewritten (compacted, atomically) when it holds several times more lines
 * than events, which also applies the retention limits. Events are rare, so
 * this costs a few small appends per hour instead of rewriting a large file.
 *
 * Bounded: at most `maxEvents` events and none older than `maxAgeDays`
 * (active alarms are kept until they resolve, up to a hard cap).
 */
export class EventStore {
  readonly file: string;
  private events = new Map<string, JamesEvent>();
  private lines = 0;
  private readonly clock: () => number;
  private readonly log: Logger;
  writes = 0;

  constructor(dataDir: string, private readonly o: EventStoreOptions) {
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o750 });
    this.file = path.join(dataDir, "events.jsonl");
    this.clock = o.clock ?? Date.now;
    this.log = o.log ?? silentLogger;
    this.load();
  }

  private load(): void {
    let text: string;
    try {
      text = fs.readFileSync(this.file, "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") this.log.warn({ area: "events", error: (err as Error).message }, "Could not read event history");
      return;
    }
    let bad = 0;
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      this.lines++;
      try {
        const rec = JSON.parse(line) as { e?: JamesEvent; d?: string };
        if (rec.e && typeof rec.e.id === "string") this.events.set(rec.e.id, rec.e);
        else if (typeof rec.d === "string") this.events.delete(rec.d);
      } catch {
        bad++;
      }
    }
    if (bad) this.log.warn({ area: "events", ignored: bad }, "Ignored unreadable lines in the event history (e.g. after a power cut)");
    this.compact();
  }

  get size(): number {
    return this.events.size;
  }

  get(id: string): JamesEvent | undefined {
    return this.events.get(id);
  }

  /** Newest first. */
  all(): JamesEvent[] {
    return [...this.events.values()].sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
  }

  /** The most recent event with this deduplication key. */
  latestByKey(dedupKey: string): JamesEvent | undefined {
    let best: JamesEvent | undefined;
    for (const e of this.events.values()) if (e.dedupKey === dedupKey && (!best || e.createdAt > best.createdAt)) best = e;
    return best;
  }

  /** Insert or update an event and persist the change (one appended line). */
  put(e: JamesEvent, persist = true): void {
    this.events.set(e.id, e);
    if (!persist) return;
    this.append(JSON.stringify({ e }));
    if (this.events.size > this.o.maxEvents * 1.1) this.compact();
    else if (this.lines > Math.max(1000, this.events.size * 4)) this.compact();
  }

  private append(line: string): void {
    try {
      fs.appendFileSync(this.file, line + "\n", { mode: 0o640 });
      this.lines++;
      this.writes++;
    } catch (err) {
      this.log.warn({ area: "events", error: (err as Error).message }, "Could not write the event history");
    }
  }

  /** Apply retention and rewrite the journal with one line per event. */
  compact(): void {
    const now = this.clock();
    const maxAgeMs = this.o.maxAgeDays * 86_400_000;
    const sorted = this.all(); // newest first
    const keep: JamesEvent[] = [];
    let inactiveKept = 0;
    for (const e of sorted) {
      const active = e.kind === "alarm" && e.active;
      const age = now - Date.parse(e.updatedAt);
      if (active) {
        // Active alarms survive retention, but never beyond twice the limit.
        if (keep.length < this.o.maxEvents * 2) keep.push(e);
        continue;
      }
      if (age > maxAgeMs) continue;
      if (inactiveKept >= this.o.maxEvents) continue;
      keep.push(e);
      inactiveKept++;
    }
    this.events = new Map(keep.map((e) => [e.id, e]));
    const tmp = `${this.file}.${process.pid}.tmp`;
    try {
      fs.writeFileSync(tmp, keep.map((e) => JSON.stringify({ e })).join("\n") + (keep.length ? "\n" : ""), { mode: 0o640 });
      fs.renameSync(tmp, this.file);
      this.lines = keep.length;
      this.writes++;
    } catch (err) {
      this.log.warn({ area: "events", error: (err as Error).message }, "Could not compact the event history");
    }
  }

  fileBytes(): number {
    try {
      return fs.statSync(this.file).size;
    } catch {
      return 0;
    }
  }
}
