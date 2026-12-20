import type { ChannelInfo, ChannelKind, JamesEvent, Severity } from "@james/marine";
import { describeError, silentLogger, type Logger } from "../adapters/common.js";

/** What a channel is asked to send. Built by the engine from an event; contains no secrets. */
export interface PushMessage {
  title: string;
  message: string;
  severity: Severity;
  /** Stable per alarm (dedup key): phones replace an earlier notification with the same tag. */
  tag: string;
  eventId: string;
  createdAt: string;
  simulated: boolean;
  test: boolean;
  recovery: boolean;
}

export type DeliveryOutcome =
  | { ok: true; evidence: "stored_locally" | "accepted_by_channel"; detail?: string }
  | { ok: false; retryable: boolean; error: string };

/**
 * A notification delivery channel. Generation (rules, engine) is separate from
 * delivery: adapters only turn a PushMessage into one attempt on one channel
 * and report what the channel actually proved.
 */
export interface DeliveryAdapter {
  readonly kind: ChannelKind;
  readonly label: string;
  /** Code exists for this channel in this release. */
  readonly implemented: boolean;
  /** Implemented and configured (credentials, recipients). */
  configured(): boolean;
  recipients(): { id: string; label: string }[];
  info(): ChannelInfo;
  deliver(msg: PushMessage, recipientId: string | null): Promise<DeliveryOutcome>;
}

/** In-app notifications: the event store itself is the delivery. Always available offline. */
export class InAppChannel implements DeliveryAdapter {
  readonly kind = "in_app" as const;
  readonly label = "James (in-app)";
  readonly implemented = true;
  configured(): boolean {
    return true;
  }
  recipients() {
    return [];
  }
  info(): ChannelInfo {
    return { id: this.kind, label: this.label, implemented: true, configured: true, detail: "Stored on the boat server and shown in the Notification Center.", recipients: [] };
  }
  async deliver(): Promise<DeliveryOutcome> {
    return { ok: true, evidence: "stored_locally" };
  }
}

export interface HomeAssistantNotifierOptions {
  url: string;
  token: string | null;
  enabled: boolean;
  recipients: { id: string; label: string; service: string }[];
  timeoutSec: number;
  iosCriticalForCritical: boolean;
  log?: Logger;
  fetchImpl?: typeof fetch;
}

const SERVICE_RE = /^[a-z0-9_]{1,100}$/;

/**
 * Home Assistant `notify.<service>` over HA's REST API, with the long-lived
 * token James already holds for its read-only sensor integration.
 *
 * This is the only code in James that asks Home Assistant to do something, and
 * it is deliberately narrow: it can only call services in the `notify` domain,
 * and only the services listed as recipients in the configuration file
 * (enforced here, not just in the UI). It never calls any other domain, so it
 * cannot switch equipment. The token never leaves the server and is never logged.
 *
 * A 2xx answer means Home Assistant accepted the call ("submitted"); it is not
 * proof that a phone displayed it.
 */
export class HomeAssistantNotifier implements DeliveryAdapter {
  readonly kind = "homeassistant" as const;
  readonly label = "Home Assistant push";
  readonly implemented = true;
  private readonly log: Logger;
  private readonly fetchImpl: typeof fetch;
  /** Paths called (tests assert nothing outside notify/ is ever requested). */
  readonly calls: string[] = [];

  constructor(private readonly o: HomeAssistantNotifierOptions) {
    this.log = o.log ?? silentLogger;
    this.fetchImpl = o.fetchImpl ?? fetch;
  }

  configured(): boolean {
    return this.o.enabled && Boolean(this.o.token) && this.o.recipients.length > 0;
  }

  recipients() {
    return this.o.recipients.map((r) => ({ id: r.id, label: r.label }));
  }

  info(): ChannelInfo {
    let detail: string;
    if (!this.o.enabled) detail = "Disabled in the configuration (notifications.homeassistant.enabled).";
    else if (!this.o.token) detail = "No Home Assistant token in the secrets file (set-ha-token).";
    else if (!this.o.recipients.length) detail = "No recipients configured (notifications.homeassistant.recipients).";
    else detail = `notify.${this.o.recipients.map((r) => r.service).join(", notify.")}`;
    return { id: this.kind, label: this.label, implemented: true, configured: this.configured(), detail, recipients: this.recipients() };
  }

  async deliver(msg: PushMessage, recipientId: string | null): Promise<DeliveryOutcome> {
    if (!this.configured()) return { ok: false, retryable: false, error: "Home Assistant notifications are not configured." };
    const r = this.o.recipients.find((x) => x.id === recipientId);
    if (!r) return { ok: false, retryable: false, error: `Unknown recipient "${recipientId}".` };
    if (!SERVICE_RE.test(r.service)) return { ok: false, retryable: false, error: "Invalid notify service name." };
    const path = `/api/services/notify/${r.service}`;
    const push: Record<string, unknown> = {
      "interruption-level": msg.recovery || msg.severity === "INFO" ? "active" : msg.severity === "CRITICAL" && this.o.iosCriticalForCritical ? "critical" : "time-sensitive",
    };
    if (push["interruption-level"] === "critical") push.sound = { name: "default", critical: 1, volume: 1.0 };
    const body = {
      title: msg.title,
      message: msg.message,
      data: {
        tag: msg.tag,
        group: "james",
        // Android companion app
        priority: msg.severity === "INFO" || msg.recovery ? "normal" : "high",
        ttl: 0,
        channel: msg.severity === "CRITICAL" || msg.severity === "ALARM" ? "James alarms" : "James",
        // iOS companion app
        push,
      },
    };
    this.calls.push(path);
    try {
      const res = await this.fetchImpl(this.o.url.replace(/\/+$/, "") + path, {
        method: "POST",
        headers: { Authorization: `Bearer ${this.o.token}`, "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.o.timeoutSec * 1000),
        redirect: "error",
      });
      await res.body?.cancel().catch(() => {});
      if (res.ok) return { ok: true, evidence: "accepted_by_channel", detail: `HTTP ${res.status}` };
      if (res.status === 401 || res.status === 403) return { ok: false, retryable: false, error: "Home Assistant rejected the access token." };
      if (res.status === 400 || res.status === 404) return { ok: false, retryable: false, error: `Home Assistant has no service notify.${r.service} (HTTP ${res.status}).` };
      return { ok: false, retryable: true, error: `Home Assistant answered HTTP ${res.status}.` };
    } catch (err) {
      const e = describeError(err);
      this.log.warn({ area: "notify", channel: "homeassistant", error: e }, "Home Assistant notification attempt failed");
      return { ok: false, retryable: true, error: `Home Assistant not reachable: ${e}` };
    }
  }
}

/**
 * Declared future channels (native James mobile push, e-mail, SMS). They show
 * up in the channel list as "planned" and refuse delivery, so policies can be
 * written for them without anything being sent. See NOTIFICATIONS.md.
 */
export class PlannedChannel implements DeliveryAdapter {
  readonly implemented = false;
  constructor(readonly kind: ChannelKind, readonly label: string, private readonly detail: string) {}
  configured(): boolean {
    return false;
  }
  recipients() {
    return [];
  }
  info(): ChannelInfo {
    return { id: this.kind, label: this.label, implemented: false, configured: false, detail: this.detail, recipients: [] };
  }
  async deliver(): Promise<DeliveryOutcome> {
    return { ok: false, retryable: false, error: `${this.label} is not available in this release.` };
  }
}

export function plannedChannels(): PlannedChannel[] {
  return [
    new PlannedChannel("mobile_push", "James mobile push", "Planned: needs a James app and a push relay (APNs/FCM). See NOTIFICATIONS.md."),
    new PlannedChannel("email", "E-mail", "Planned: needs an SMTP relay or e-mail API and internet access."),
    new PlannedChannel("sms", "SMS", "Planned: needs an SMS gateway or the cellular modem."),
  ];
}

/** Used by tests and simulations to describe an event in a log line without its message body. */
export const eventRef = (e: JamesEvent) => ({ id: e.id, type: e.type, severity: e.severity, simulated: e.simulated });
