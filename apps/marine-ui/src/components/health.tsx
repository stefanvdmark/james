/**
 * Status vocabulary shared by the Reliability page, the Notification Center and
 * the bell. Status is never colour alone: every badge carries an icon and a word.
 */
import { useState, type ReactNode } from "react";
import { AlertOctagon, AlertTriangle, CheckCircle2, ChevronDown, Clock, FlaskConical, HelpCircle, Info, Siren, XCircle } from "lucide-react";
import { CATEGORY_LABEL, HEALTH_LABEL, type Delivery, type HealthLevel, type JamesEvent, type Severity } from "@james/marine";
import { cx, Pill } from "./common";

export const HEALTH_TONE: Record<HealthLevel, "ok" | "warn" | "crit" | "neutral"> = {
  healthy: "ok",
  degraded: "warn",
  unhealthy: "crit",
  unknown: "neutral",
  stale: "neutral",
};

const HEALTH_ICON: Record<HealthLevel, typeof CheckCircle2> = {
  healthy: CheckCircle2,
  degraded: AlertTriangle,
  unhealthy: XCircle,
  unknown: HelpCircle,
  stale: Clock,
};

export function HealthIcon({ level, size = 16, className }: { level: HealthLevel; size?: number; className?: string }) {
  const I = HEALTH_ICON[level];
  const color = { ok: "text-ok", warn: "text-warn", crit: "text-destructive", neutral: "text-muted-foreground" }[HEALTH_TONE[level]];
  return <I size={size} className={cx(color, className)} aria-hidden />;
}

export function HealthBadge({ level, label, className }: { level: HealthLevel; label?: string; className?: string }) {
  return (
    <Pill tone={HEALTH_TONE[level]} className={className}>
      <HealthIcon level={level} size={12} className="text-current" />
      {label ?? HEALTH_LABEL[level]}
    </Pill>
  );
}

export const SEVERITY_LABEL: Record<Severity, string> = { INFO: "Info", WARNING: "Warning", ALARM: "Alarm", CRITICAL: "Critical" };

export function SeverityIcon({ severity, size = 16, className }: { severity: Severity; size?: number; className?: string }) {
  const I = severity === "CRITICAL" ? Siren : severity === "ALARM" ? AlertOctagon : severity === "WARNING" ? AlertTriangle : Info;
  const color = severity === "INFO" ? "text-muted-foreground" : severity === "WARNING" ? "text-warn" : "text-destructive";
  return <I size={size} className={cx(color, className)} aria-hidden />;
}

export function SeverityBadge({ severity, className }: { severity: Severity; className?: string }) {
  if (severity === "CRITICAL") {
    return (
      <span className={cx("inline-flex items-center gap-1 rounded-full bg-destructive px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wider text-white", className)}>
        <Siren size={12} aria-hidden /> Critical
      </span>
    );
  }
  return (
    <Pill tone={severity === "ALARM" ? "crit" : severity === "WARNING" ? "warn" : "neutral"} className={className}>
      <SeverityIcon severity={severity} size={12} className="text-current" />
      {SEVERITY_LABEL[severity]}
    </Pill>
  );
}

/** "Simulation" / "Test" label: simulated and test events must never pass for real ones. */
export function SyntheticBadge({ e }: { e: Pick<JamesEvent, "simulated" | "test"> }) {
  if (!e.simulated && !e.test) return null;
  return (
    <Pill tone="demo">
      <FlaskConical size={12} aria-hidden /> {e.simulated ? "Simulation" : "Test"}
    </Pill>
  );
}

export function fmtDuration(sec: number | null | undefined): string {
  if (sec === null || sec === undefined || !Number.isFinite(sec)) return "—";
  const s = Math.max(0, Math.round(sec));
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min`;
  if (s < 86_400) return `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`;
  return `${Math.floor(s / 86_400)} d ${Math.floor((s % 86_400) / 3600)} h`;
}

/** Relative time ("5 min ago") with the absolute time in the title. */
export function Ago({ at, now = Date.now(), prefix }: { at: string | null | undefined; now?: number; prefix?: string }) {
  if (!at) return <span className="text-faint">—</span>;
  const t = Date.parse(at);
  const sec = (now - t) / 1000;
  const text = sec < 45 ? "just now" : `${fmtDuration(sec).split(" ").slice(0, 2).join(" ")} ago`;
  return (
    <time dateTime={at} title={new Date(t).toLocaleString()}>
      {prefix}
      {text}
    </time>
  );
}

export function fmtBytes(n: number | null | undefined): string {
  if (n === null || n === undefined) return "—";
  if (n >= 1e12) return `${(n / 1e12).toFixed(1)} TB`;
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)} GB`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(0)} MB`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(0)} kB`;
  return `${n} B`;
}

const DELIVERY_TEXT: Record<Delivery["status"], string> = {
  queued: "Queued",
  retrying: "Retrying",
  submitted: "Submitted",
  delivered: "Stored",
  failed: "Failed",
  skipped: "Skipped",
  expired: "Expired",
};

const CHANNEL_LABEL: Record<Delivery["channel"], string> = {
  in_app: "James",
  homeassistant: "Home Assistant",
  mobile_push: "Mobile push",
  email: "E-mail",
  sms: "SMS",
};

/** One delivery attempt, described by what the channel actually proved. */
export function DeliveryLine({ d }: { d: Delivery }) {
  const tone = d.status === "failed" || d.status === "expired" ? "text-destructive" : d.status === "retrying" || d.status === "queued" ? "text-warn" : d.status === "skipped" ? "text-faint" : "text-ok";
  const explain =
    d.evidence === "accepted_by_channel"
      ? "Accepted by Home Assistant. Delivery to the phone is not confirmed."
      : d.evidence === "stored_locally"
        ? "In the Notification Center."
        : d.status === "retrying"
          ? `Attempt ${d.attempts} failed${d.nextAttemptAt ? `; next try ${new Date(d.nextAttemptAt).toLocaleTimeString()}` : ""}.`
          : (d.error ?? "");
  return (
    <li className="flex flex-wrap items-baseline gap-x-2 text-xs">
      <span className="font-semibold">{CHANNEL_LABEL[d.channel]}</span>
      {d.recipient && <span className="text-muted-foreground">→ {d.recipient}</span>}
      <span className={cx("font-semibold uppercase tracking-wider", tone)}>{DELIVERY_TEXT[d.status]}</span>
      <span className="text-muted-foreground">{d.reason !== "raise" && d.reason !== "test" ? `(${d.reason}) ` : ""}{explain}</span>
      {d.error && d.evidence === "none" && d.status !== "retrying" ? null : d.error && <span className="w-full text-faint">{d.error}</span>}
    </li>
  );
}

export function EventStateText({ e }: { e: JamesEvent }) {
  if (e.kind === "alarm" && e.active) return <span className="font-semibold text-destructive">Active{e.acknowledgedAt ? " · acknowledged" : ""}</span>;
  if (e.kind === "alarm") return <span className="text-ok">Resolved{e.resolvedAt ? <> <Ago at={e.resolvedAt} /></> : null}{e.resolution === "expired" ? " (no longer monitored)" : ""}</span>;
  return null;
}

/** Compact event row used in the bell panel and the timeline. */
export function EventRow({ e, actions, now, expandable = true }: { e: JamesEvent; actions?: ReactNode; now?: number; expandable?: boolean }) {
  const [open, setOpen] = useState(false);
  const unread = e.notify && !e.readAt && !e.dismissedAt;
  return (
    <li className={cx("rounded-xl border p-3", e.kind === "alarm" && e.active ? (e.severity === "INFO" ? "border-border" : e.severity === "WARNING" ? "border-warn/50" : "border-destructive/70") : "border-border/70", e.simulated || e.test ? "demo-stripes-soft" : "")} data-testid="event-row">
      <div className="flex items-start gap-3">
        <SeverityIcon severity={e.severity} size={20} className="mt-0.5 shrink-0" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <p className={cx("text-sm", unread ? "font-semibold" : "font-medium")}>{e.title}</p>
            {unread && <span className="size-2 rounded-full bg-primary" aria-label="Unread" />}
          </div>
          <p className="mt-0.5 text-sm text-muted-foreground">{e.message}</p>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
            <SeverityBadge severity={e.severity} />
            <SyntheticBadge e={e} />
            <span>{CATEGORY_LABEL[e.category]}</span>
            <Ago at={e.createdAt} now={now} />
            {e.occurrences > 1 && <span>{e.occurrences}×</span>}
            <EventStateText e={e} />
          </div>
          {expandable && (
            <button type="button" onClick={() => setOpen((o) => !o)} className="mt-2 inline-flex min-h-8 items-center gap-1 text-xs font-medium text-primary" aria-expanded={open}>
              <ChevronDown size={14} className={cx("transition-transform", open && "rotate-180")} /> Details
            </button>
          )}
          {open && (
            <div className="mt-2 space-y-2 rounded-lg bg-muted/40 p-2.5 text-xs">
              <p>
                <span className="text-muted-foreground">Detected</span> {new Date(e.createdAt).toLocaleString()} · <span className="text-muted-foreground">source</span> {e.source}
                {e.acknowledgedAt && <> · <span className="text-muted-foreground">acknowledged</span> {new Date(e.acknowledgedAt).toLocaleString()}</>}
              </p>
              {e.deliveries.length > 0 ? (
                <ul className="space-y-1">
                  {e.deliveries.map((d) => (
                    <DeliveryLine key={d.id} d={d} />
                  ))}
                </ul>
              ) : (
                <p className="text-muted-foreground">Recorded in the timeline only (below the notification threshold of its policy).</p>
              )}
            </div>
          )}
        </div>
      </div>
      {actions && <div className="mt-2 flex flex-wrap justify-end gap-2">{actions}</div>}
    </li>
  );
}
