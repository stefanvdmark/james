import crypto from "node:crypto";
import {
  atLeast,
  severityRank,
  type ChannelKind,
  type Delivery,
  type DeliveryReason,
  type EventCategory,
  type EventSubject,
  type JamesEvent,
  type NotificationSummary,
  type Severity,
  type VesselMode,
} from "@james/marine";
import type { Config, Policy } from "@james/marine/schema";
import { silentLogger, type Logger } from "../adapters/common.js";
import type { DeliveryAdapter, PushMessage } from "./adapters.js";
import type { EventStore } from "./store.js";

export type NotificationsConfig = Config["notifications"];

export interface EffectivePolicy {
  enabled: boolean;
  minSeverity: Severity;
  pushMinSeverity: Severity;
  channels: ChannelKind[];
  recipients: string[] | null;
  cooldownSec: number;
  repeatIntervalSec: number;
  maxRepeats: number;
  recovery: boolean;
  escalation: { afterSec: number; channels: ChannelKind[] } | null;
}

const BUILTIN: EffectivePolicy = {
  enabled: true,
  minSeverity: "WARNING",
  pushMinSeverity: "WARNING",
  channels: [],
  recipients: null,
  cooldownSec: 600,
  repeatIntervalSec: 0,
  maxRepeats: 3,
  recovery: true,
  escalation: null,
};

/** defaults → category → mode defaults → mode category; later layers win field by field. */
export function resolvePolicy(cfg: NotificationsConfig, category: EventCategory, mode: VesselMode): EffectivePolicy {
  const layers: (Policy | undefined)[] = [cfg.defaults, cfg.categories[category], cfg.modes[mode]?.defaults, cfg.modes[mode]?.categories?.[category]];
  const p: EffectivePolicy = { ...BUILTIN };
  let pushMinSet = false;
  for (const l of layers) {
    if (!l) continue;
    if (l.enabled !== undefined) p.enabled = l.enabled;
    if (l.minSeverity) p.minSeverity = l.minSeverity;
    if (l.pushMinSeverity) {
      p.pushMinSeverity = l.pushMinSeverity;
      pushMinSet = true;
    }
    if (l.channels) p.channels = l.channels.filter((c) => c !== "in_app");
    if (l.recipients) p.recipients = l.recipients;
    if (l.cooldownSec !== undefined) p.cooldownSec = l.cooldownSec;
    if (l.repeatIntervalSec !== undefined) p.repeatIntervalSec = l.repeatIntervalSec;
    if (l.maxRepeats !== undefined) p.maxRepeats = l.maxRepeats;
    if (l.recovery !== undefined) p.recovery = l.recovery;
    if (l.escalation) p.escalation = { afterSec: l.escalation.afterSec, channels: l.escalation.channels.filter((c) => c !== "in_app") };
  }
  if (!pushMinSet) p.pushMinSeverity = p.minSeverity;
  return p;
}

export interface RaiseInput {
  dedupKey: string;
  type: string;
  category: EventCategory;
  severity: Severity;
  title: string;
  message: string;
  source: string;
  subject?: EventSubject | null;
  link?: string | null;
  context?: Record<string, string | number | boolean | null>;
  simulated?: boolean;
  test?: boolean;
  correlationId?: string;
  /** When the condition was first observed (epoch ms), e.g. before a debounce period. */
  at?: number;
  /** Explicit push targets (test notifications); bypasses the category's channel policy. */
  targets?: { channel: ChannelKind; recipient: string | null }[];
  /** Simulations push only when asked to. */
  allowPush?: boolean;
}

export interface ListFilter {
  scope?: "notifications" | "timeline";
  severities?: Severity[];
  categories?: EventCategory[];
  state?: "active" | "resolved" | "all";
  includeDismissed?: boolean;
  includeSimulated?: boolean;
  limit?: number;
  before?: string;
}

export interface EngineOptions {
  store: EventStore;
  vesselId: string;
  config: NotificationsConfig;
  adapters: DeliveryAdapter[];
  mode: () => VesselMode;
  clock?: () => number;
  log?: Logger;
  /** Interval of the retry/repeat/escalation loop. */
  tickMs?: number;
}

const MAX_DELIVERIES = 40;
/** Minimum spacing between pushes of a re-opened ALARM/CRITICAL inside its cooldown. */
const MIN_ALARM_SPACING_MS = 60_000;

/**
 * The James Notification Engine: one place where events are created,
 * deduplicated, persisted and handed to delivery channels.
 *
 * - raise/resolve manage alarms (conditions with a lifecycle); record() logs moments.
 * - Deduplication: one active event per dedupKey; repeats update it instead of
 *   creating new ones. A re-occurrence shortly after it resolved (cooldown)
 *   re-opens the same event without a new push (ALARM and above still push,
 *   at most once a minute).
 * - Delivery is asynchronous with bounded, exponential retries; each attempt is
 *   recorded on the event and the original detection time is kept.
 * - Acknowledging stops repeats and escalation but does not resolve anything.
 */
export class NotificationEngine {
  private readonly store: EventStore;
  private readonly adapters = new Map<ChannelKind, DeliveryAdapter>();
  private readonly clock: () => number;
  private readonly log: Logger;
  private listeners = new Set<() => void>();
  private emitTimer: NodeJS.Timeout | null = null;
  private tickTimer: NodeJS.Timeout | null = null;
  private inflight = new Set<string>();
  private ticking: Promise<void> | null = null;

  constructor(private readonly o: EngineOptions) {
    this.store = o.store;
    this.clock = o.clock ?? Date.now;
    this.log = o.log ?? silentLogger;
    for (const a of o.adapters) this.adapters.set(a.kind, a);
  }

  get config(): NotificationsConfig {
    return this.o.config;
  }

  channels() {
    return [...this.adapters.values()].map((a) => a.info());
  }

  policy(category: EventCategory, mode: VesselMode = this.o.mode()): EffectivePolicy {
    return resolvePolicy(this.o.config, category, mode);
  }

  start(): void {
    if (this.tickTimer) return;
    this.tickTimer = setInterval(() => void this.tick(), this.o.tickMs ?? 15_000);
    this.tickTimer.unref?.();
    // Deliveries left queued before a restart resume on the first tick.
    void this.tick();
  }

  stop(): void {
    if (this.tickTimer) clearInterval(this.tickTimer);
    this.tickTimer = null;
    if (this.emitTimer) clearTimeout(this.emitTimer);
    this.emitTimer = null;
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private changed(): void {
    if (this.emitTimer) return;
    this.emitTimer = setTimeout(() => {
      this.emitTimer = null;
      for (const fn of this.listeners) fn();
    }, 100);
    this.emitTimer.unref?.();
  }

  private iso(ms = this.clock()): string {
    return new Date(ms).toISOString();
  }

  isActive(dedupKey: string): boolean {
    const e = this.store.latestByKey(dedupKey);
    return Boolean(e && e.kind === "alarm" && e.active);
  }

  get(id: string): JamesEvent | undefined {
    return this.store.get(id);
  }

  // --- creating events --------------------------------------------------

  private newEvent(input: RaiseInput, kind: "alarm" | "event", now: number): JamesEvent {
    const at = this.iso(Math.min(input.at ?? now, now));
    return {
      id: crypto.randomUUID(),
      vesselId: this.o.vesselId,
      createdAt: at,
      updatedAt: this.iso(now),
      lastSeenAt: this.iso(now),
      occurrences: 1,
      source: input.source,
      type: input.type,
      category: input.category,
      severity: input.severity,
      title: input.title.slice(0, 120),
      message: input.message.slice(0, 600),
      subject: input.subject ?? null,
      link: input.link ?? null,
      context: input.context ?? {},
      kind,
      active: kind === "alarm",
      resolvedAt: null,
      resolution: null,
      acknowledgedAt: null,
      readAt: null,
      dismissedAt: null,
      notify: false,
      dedupKey: input.dedupKey,
      correlationId: input.correlationId ?? crypto.randomUUID(),
      simulated: Boolean(input.simulated),
      test: Boolean(input.test),
      escalatedAt: null,
      deliveries: [],
    };
  }

  /** Raise (or keep raised) an alarm. Idempotent while the alarm is active. */
  raise(input: RaiseInput): JamesEvent {
    const now = this.clock();
    const policy = this.policy(input.category);
    const prev = this.store.latestByKey(input.dedupKey);

    if (prev && prev.kind === "alarm" && prev.active) {
      prev.lastSeenAt = this.iso(now);
      const upgraded = severityRank(input.severity) > severityRank(prev.severity);
      const changed = upgraded || input.severity !== prev.severity || input.message !== prev.message;
      if (!changed) {
        this.store.put(prev, false); // lastSeenAt only: not worth a disk write
        return prev;
      }
      prev.severity = input.severity;
      prev.title = input.title.slice(0, 120);
      prev.message = input.message.slice(0, 600);
      prev.context = { ...prev.context, ...input.context };
      prev.updatedAt = this.iso(now);
      if (upgraded) {
        // Worse than before: it needs attention again.
        prev.acknowledgedAt = null;
        prev.readAt = null;
        prev.notify = policy.enabled && atLeast(prev.severity, policy.minSeverity);
        this.addPushDeliveries(prev, policy, "raise", input);
      }
      this.store.put(prev);
      this.changed();
      void this.tick();
      return prev;
    }

    // Re-occurrence within the cooldown after it resolved: re-open, do not flood.
    if (prev && prev.kind === "alarm" && !prev.active && prev.resolvedAt && now - Date.parse(prev.resolvedAt) < policy.cooldownSec * 1000 && prev.simulated === Boolean(input.simulated)) {
      prev.active = true;
      prev.resolvedAt = null;
      prev.resolution = null;
      prev.acknowledgedAt = null;
      prev.readAt = null;
      prev.dismissedAt = null;
      prev.occurrences++;
      prev.severity = input.severity;
      prev.title = input.title.slice(0, 120);
      prev.message = input.message.slice(0, 600);
      prev.context = { ...prev.context, ...input.context, reopenedAt: this.iso(now) };
      prev.updatedAt = prev.lastSeenAt = this.iso(now);
      prev.notify = policy.enabled && atLeast(prev.severity, policy.minSeverity);
      const lastPush = Math.max(0, ...prev.deliveries.filter((d) => d.channel !== "in_app" && d.reason !== "recovery").map((d) => Date.parse(d.createdAt)));
      if (atLeast(prev.severity, "ALARM") && now - lastPush >= MIN_ALARM_SPACING_MS) this.addPushDeliveries(prev, policy, "raise", input);
      else this.addSkipped(prev, policy, "raise", input, `Re-occurred within the ${policy.cooldownSec} s cooldown; not sent again.`);
      this.store.put(prev);
      this.changed();
      void this.tick();
      return prev;
    }

    const e = this.newEvent(input, "alarm", now);
    e.notify = policy.enabled && atLeast(e.severity, policy.minSeverity);
    this.addInApp(e, "raise");
    this.addPushDeliveries(e, policy, input.test ? "test" : "raise", input);
    this.store.put(e);
    this.log.info({ area: "events", type: e.type, severity: e.severity, simulated: e.simulated || undefined, test: e.test || undefined }, `Alarm raised: ${e.title}`);
    this.changed();
    void this.tick();
    return e;
  }

  /** Resolve the active alarm with this key, if any. */
  resolve(dedupKey: string, opts: { message?: string; at?: number; resolution?: "cleared" | "manual" | "expired"; context?: JamesEvent["context"] } = {}): JamesEvent | null {
    const e = this.store.latestByKey(dedupKey);
    if (!e || e.kind !== "alarm" || !e.active) return null;
    const now = this.clock();
    const policy = this.policy(e.category);
    e.active = false;
    e.resolvedAt = this.iso(Math.min(opts.at ?? now, now));
    e.resolution = opts.resolution ?? "cleared";
    e.updatedAt = this.iso(now);
    e.context = { ...e.context, ...opts.context, durationSec: Math.round((Date.parse(e.resolvedAt) - Date.parse(e.createdAt)) / 1000) };
    if (opts.message) e.context.resolutionMessage = opts.message.slice(0, 300);
    // Alarm pushes still waiting (e.g. no internet): replace them by one recovery message.
    const pending = new Set<string>();
    const informed = new Set<string>();
    for (const d of e.deliveries) {
      if (d.channel === "in_app" || d.reason === "recovery") continue;
      const key = `${d.channel}|${d.recipient ?? ""}`;
      if (d.status === "queued" || d.status === "retrying") {
        d.status = "skipped";
        d.nextAttemptAt = null;
        d.error = "Resolved before it could be delivered; a recovery message carries the details.";
        pending.add(key);
      } else if (d.status === "submitted" || d.status === "delivered") informed.add(key);
    }
    if (policy.recovery && !e.test) {
      for (const key of new Set([...informed, ...pending])) {
        const [channel, recipient] = key.split("|") as [ChannelKind, string];
        e.deliveries.push(this.delivery(channel, recipient || null, "recovery", now));
      }
    }
    this.trimDeliveries(e);
    this.store.put(e);
    this.log.info({ area: "events", type: e.type, durationSec: e.context.durationSec }, `Alarm resolved: ${e.title}`);
    this.changed();
    void this.tick();
    return e;
  }

  /** Record a moment (boot, restart, backup finished). Repeats within the cooldown are folded into one event. */
  record(input: RaiseInput): JamesEvent {
    const now = this.clock();
    const policy = this.policy(input.category);
    const prev = this.store.latestByKey(input.dedupKey);
    if (prev && prev.kind === "event" && now - Date.parse(prev.updatedAt) < policy.cooldownSec * 1000 && !input.test) {
      prev.occurrences++;
      prev.updatedAt = prev.lastSeenAt = this.iso(now);
      prev.message = input.message.slice(0, 600);
      prev.context = { ...prev.context, ...input.context };
      this.store.put(prev);
      this.changed();
      return prev;
    }
    const e = this.newEvent(input, "event", now);
    e.notify = policy.enabled && atLeast(e.severity, policy.minSeverity);
    this.addInApp(e, input.test ? "test" : "raise");
    this.addPushDeliveries(e, policy, input.test ? "test" : "raise", input);
    this.store.put(e);
    this.log.info({ area: "events", type: e.type, severity: e.severity, simulated: e.simulated || undefined }, `Event: ${e.title}`);
    this.changed();
    void this.tick();
    return e;
  }

  // --- deliveries --------------------------------------------------------

  private delivery(channel: ChannelKind, recipient: string | null, reason: DeliveryReason, now: number): Delivery {
    return {
      id: crypto.randomUUID(),
      channel,
      recipient,
      reason,
      status: "queued",
      attempts: 0,
      createdAt: this.iso(now),
      lastAttemptAt: null,
      nextAttemptAt: this.iso(now),
      submittedAt: null,
      error: null,
      evidence: "none",
    };
  }

  private addInApp(e: JamesEvent, reason: DeliveryReason): void {
    if (!e.notify) return;
    const d = this.delivery("in_app", null, reason, this.clock());
    d.status = "delivered";
    d.attempts = 1;
    d.lastAttemptAt = d.submittedAt = d.createdAt;
    d.nextAttemptAt = null;
    d.evidence = "stored_locally";
    e.deliveries.push(d);
  }

  private targets(e: JamesEvent, policy: EffectivePolicy, channels: ChannelKind[], input?: RaiseInput): { channel: ChannelKind; recipient: string | null }[] {
    if (input?.targets) return input.targets;
    const out: { channel: ChannelKind; recipient: string | null }[] = [];
    for (const ch of channels) {
      const a = this.adapters.get(ch);
      if (!a) continue;
      const rec = a.recipients().map((r) => r.id);
      const chosen = policy.recipients ? rec.filter((r) => policy.recipients!.includes(r)) : rec;
      if (!chosen.length) out.push({ channel: ch, recipient: null });
      for (const r of chosen) out.push({ channel: ch, recipient: r });
    }
    return out;
  }

  private addPushDeliveries(e: JamesEvent, policy: EffectivePolicy, reason: DeliveryReason, input?: RaiseInput, channels = policy.channels): void {
    const now = this.clock();
    const explicit = Boolean(input?.targets);
    if (!explicit) {
      if (!policy.enabled || !atLeast(e.severity, policy.pushMinSeverity)) return;
      if (e.simulated && !input?.allowPush) return;
    }
    for (const t of this.targets(e, policy, channels, input)) {
      if (t.channel === "in_app") continue;
      const d = this.delivery(t.channel, t.recipient, reason, now);
      const a = this.adapters.get(t.channel);
      if (!a?.configured()) {
        d.status = "skipped";
        d.nextAttemptAt = null;
        d.error = a ? `${a.label} is not ${a.implemented ? "configured" : "available in this release"}.` : "Unknown channel.";
      }
      e.deliveries.push(d);
    }
    this.trimDeliveries(e);
  }

  private addSkipped(e: JamesEvent, policy: EffectivePolicy, reason: DeliveryReason, input: RaiseInput, why: string): void {
    if (!policy.enabled || !atLeast(e.severity, policy.pushMinSeverity) || (e.simulated && !input.allowPush)) return;
    const now = this.clock();
    for (const t of this.targets(e, policy, policy.channels, input)) {
      const d = this.delivery(t.channel, t.recipient, reason, now);
      d.status = "skipped";
      d.nextAttemptAt = null;
      d.error = why;
      e.deliveries.push(d);
    }
    this.trimDeliveries(e);
  }

  private trimDeliveries(e: JamesEvent): void {
    if (e.deliveries.length <= MAX_DELIVERIES) return;
    const open = e.deliveries.filter((d) => d.status === "queued" || d.status === "retrying");
    const done = e.deliveries.filter((d) => d.status !== "queued" && d.status !== "retrying");
    e.deliveries = [...done.slice(-(MAX_DELIVERIES - open.length)), ...open];
  }

  buildMessage(e: JamesEvent, d: Delivery): PushMessage {
    const now = this.clock();
    const prefix = e.test ? "[TEST] " : e.simulated ? "[SIMULATION] " : "";
    const recovery = d.reason === "recovery";
    const detected = new Date(e.createdAt);
    const hhmm = `${detected.toISOString().slice(11, 16)} UTC`;
    let message: string;
    let title: string;
    if (recovery) {
      title = `${prefix}Resolved: ${e.title}`;
      const dur = typeof e.context.durationSec === "number" ? ` after ${fmtDuration(e.context.durationSec)}` : "";
      message = `${(e.context.resolutionMessage as string | undefined) ?? "The condition has cleared"}${dur}. First detected ${detected.toISOString().slice(0, 10)} ${hhmm}.`;
    } else {
      title = `${prefix}${e.severity === "INFO" ? "" : `${e.severity}: `}${e.title}`;
      message = e.message;
      if (d.reason === "repeat") message += " (Reminder: still active and not acknowledged.)";
      if (d.reason === "escalation") message += " (Escalated: not acknowledged.)";
      // Late delivery (e.g. after an outage): say when it actually happened.
      if (now - Date.parse(e.createdAt) > 120_000) message += ` Detected ${detected.toISOString().slice(0, 10)} ${hhmm}.`;
    }
    if (e.simulated) message += " This is a simulation: nothing on board was affected.";
    return { title, message, severity: recovery ? "INFO" : e.severity, tag: `james-${e.dedupKey}`.slice(0, 64), eventId: e.id, createdAt: e.createdAt, simulated: e.simulated, test: e.test, recovery };
  }

  private async attempt(e: JamesEvent, d: Delivery): Promise<void> {
    const a = this.adapters.get(d.channel);
    const now = this.clock();
    const r = this.o.config.retry;
    if (!a) {
      d.status = "failed";
      d.error = "Unknown channel.";
      d.nextAttemptAt = null;
      return;
    }
    if (now - Date.parse(e.createdAt) > r.maxAgeSec * 1000 && d.reason !== "recovery") {
      d.status = "expired";
      d.nextAttemptAt = null;
      d.error = `Not delivered within ${fmtDuration(r.maxAgeSec)}; retries stopped.`;
      return;
    }
    d.attempts++;
    d.lastAttemptAt = this.iso(now);
    const out = await a.deliver(this.buildMessage(e, d), d.recipient);
    const after = this.clock();
    if (out.ok) {
      d.status = out.evidence === "stored_locally" ? "delivered" : "submitted";
      d.evidence = out.evidence;
      d.submittedAt = this.iso(after);
      d.nextAttemptAt = null;
      d.error = null;
      return;
    }
    d.error = out.error.slice(0, 200);
    if (!out.retryable || d.attempts >= r.maxAttempts) {
      d.status = "failed";
      d.nextAttemptAt = null;
      if (out.retryable) d.error = `${d.error} Gave up after ${d.attempts} attempts.`;
      return;
    }
    d.status = "retrying";
    const delay = Math.min(r.maxDelaySec, r.baseDelaySec * 2 ** (d.attempts - 1)) * 1000;
    d.nextAttemptAt = this.iso(after + delay);
  }

  /** Run due deliveries, repeats and escalations. Safe to call often; runs one at a time. */
  tick(): Promise<void> {
    if (this.ticking) return this.ticking.then(() => this.runTick());
    return this.runTick();
  }

  private runTick(): Promise<void> {
    if (this.ticking) return this.ticking;
    this.ticking = this.doTick().finally(() => {
      this.ticking = null;
    });
    return this.ticking;
  }

  private async doTick(): Promise<void> {
    const now = this.clock();
    const due: [JamesEvent, Delivery][] = [];
    for (const e of this.store.all()) {
      if (e.kind === "alarm" && e.active && !e.acknowledgedAt) this.scheduleFollowUps(e, now);
      for (const d of e.deliveries) {
        if ((d.status === "queued" || d.status === "retrying") && d.nextAttemptAt && Date.parse(d.nextAttemptAt) <= now && !this.inflight.has(d.id)) due.push([e, d]);
      }
    }
    if (!due.length) return;
    await Promise.all(
      due.map(async ([e, d]) => {
        this.inflight.add(d.id);
        try {
          await this.attempt(e, d);
        } catch (err) {
          d.status = "failed";
          d.error = `Internal error: ${(err as Error).message}`.slice(0, 200);
          d.nextAttemptAt = null;
        } finally {
          this.inflight.delete(d.id);
        }
        e.updatedAt = this.iso();
        this.store.put(e);
      }),
    );
    this.changed();
  }

  private scheduleFollowUps(e: JamesEvent, now: number): void {
    const policy = this.policy(e.category);
    if (!policy.enabled || e.test) return;
    let added = false;
    const pushes = e.deliveries.filter((d) => d.channel !== "in_app" && (d.reason === "raise" || d.reason === "repeat") && d.status !== "skipped");
    if (policy.repeatIntervalSec > 0 && pushes.length) {
      // One round = all deliveries created at the same moment (one per channel/recipient).
      const rounds = new Set(e.deliveries.filter((d) => d.reason === "repeat").map((d) => d.createdAt)).size;
      const last = Math.max(...pushes.map((d) => Date.parse(d.createdAt)));
      if (rounds < policy.maxRepeats && now - last >= policy.repeatIntervalSec * 1000) {
        this.addPushDeliveries(e, policy, "repeat");
        added = true;
      }
    }
    if (policy.escalation && !e.escalatedAt && policy.escalation.channels.length && now - Date.parse(e.createdAt) >= policy.escalation.afterSec * 1000 && atLeast(e.severity, policy.pushMinSeverity) && (!e.simulated || pushes.length)) {
      e.escalatedAt = this.iso(now);
      this.addPushDeliveries(e, policy, "escalation", { allowPush: true } as RaiseInput, policy.escalation.channels);
      added = true;
    }
    if (added) {
      e.updatedAt = this.iso(now);
      this.store.put(e);
    }
  }

  // --- user actions -------------------------------------------------------

  /** A person has seen it. Stops reminders and escalation; does not resolve the alarm. */
  acknowledge(id: string): JamesEvent | null {
    const e = this.store.get(id);
    if (!e) return null;
    const now = this.iso();
    if (e.kind === "alarm" && e.active && !e.acknowledgedAt) e.acknowledgedAt = now;
    e.readAt ??= now;
    e.updatedAt = now;
    this.store.put(e);
    this.changed();
    return e;
  }

  markRead(id: string): JamesEvent | null {
    const e = this.store.get(id);
    if (!e) return null;
    if (!e.readAt) {
      e.readAt = this.iso();
      e.updatedAt = e.readAt;
      this.store.put(e);
      this.changed();
    }
    return e;
  }

  markAllRead(): number {
    const now = this.iso();
    let n = 0;
    for (const e of this.store.all()) {
      if (e.notify && !e.readAt) {
        e.readAt = now;
        e.updatedAt = now;
        this.store.put(e);
        n++;
      }
    }
    if (n) this.changed();
    return n;
  }

  /** Remove from the Notification Center. Active alarms cannot be dismissed. */
  dismiss(id: string): { ok: true; event: JamesEvent } | { ok: false; reason: string } {
    const e = this.store.get(id);
    if (!e) return { ok: false, reason: "not_found" };
    if (e.kind === "alarm" && e.active) return { ok: false, reason: "active" };
    const now = this.iso();
    e.dismissedAt = now;
    e.readAt ??= now;
    e.updatedAt = now;
    this.store.put(e);
    this.changed();
    return { ok: true, event: e };
  }

  // --- queries --------------------------------------------------------------

  list(f: ListFilter = {}): JamesEvent[] {
    const limit = Math.max(1, Math.min(500, f.limit ?? 100));
    const out: JamesEvent[] = [];
    for (const e of this.store.all()) {
      if (f.before && e.createdAt >= f.before) continue;
      if (f.scope === "notifications" && !e.notify) continue;
      if (!f.includeDismissed && f.scope === "notifications" && e.dismissedAt) continue;
      if (f.includeSimulated === false && (e.simulated || e.test)) continue;
      if (f.severities?.length && !f.severities.includes(e.severity)) continue;
      if (f.categories?.length && !f.categories.includes(e.category)) continue;
      if (f.state === "active" && !(e.kind === "alarm" && e.active)) continue;
      if (f.state === "resolved" && !(e.kind === "event" || !e.active)) continue;
      out.push(e);
      if (out.length >= limit) break;
    }
    return out;
  }

  activeAlarms(): JamesEvent[] {
    return this.store.all().filter((e) => e.kind === "alarm" && e.active);
  }

  summary(): NotificationSummary {
    let unread = 0;
    let activeAlarms = 0;
    let highest: Severity | null = null;
    for (const e of this.store.all()) {
      if (!e.notify) continue;
      if (!e.readAt && !e.dismissedAt) unread++;
      if (e.kind === "alarm" && e.active) {
        activeAlarms++;
        if (!highest || severityRank(e.severity) > severityRank(highest)) highest = e.severity;
      }
    }
    return { unread, activeAlarms, highestActive: highest, latest: this.list({ scope: "notifications", limit: 5 }) };
  }

  /** Wait until the given event has no queued deliveries (or the timeout passes). */
  async settle(id: string, timeoutMs: number): Promise<JamesEvent | undefined> {
    const start = Date.now();
    for (;;) {
      await this.tick();
      const e = this.store.get(id);
      const open = e?.deliveries.some((d) => d.status === "queued" || (d.status === "retrying" && d.attempts === 0));
      if (!open || Date.now() - start > timeoutMs) return e;
      await new Promise((r) => setTimeout(r, 50));
    }
  }
}

export function fmtDuration(sec: number): string {
  if (sec < 90) return `${Math.round(sec)} s`;
  if (sec < 5400) return `${Math.round(sec / 60)} min`;
  if (sec < 172_800) return `${(sec / 3600).toFixed(1).replace(/\.0$/, "")} h`;
  return `${Math.round(sec / 86_400)} days`;
}
