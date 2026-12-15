import type { WidgetInstance } from "@james/marine";
import { useMetric } from "../../lib/hooks";
import { AvailabilityTag, cx } from "../common";

const PLACEHOLDER: Record<string, string> = {
  unavailable: "—",
  invalid: "—",
  waiting: "…",
  not_configured: "—",
};

/**
 * Numeric instrument. Missing data is never rendered as zero; stale values are
 * dimmed and labelled with their age; the source is always visible.
 */
export function NumericInstrument({ widget, compact }: { widget: Pick<WidgetInstance, "metric" | "label" | "decimals" | "staleAfterSec">; compact?: boolean }) {
  const m = useMetric(widget.metric, { decimals: widget.decimals, staleAfterSec: widget.staleAfterSec });
  const live = m.availability === "live";
  const stale = m.availability === "stale";
  const f = m.formatted;
  const sideColor = f?.side === "port" ? "text-port" : f?.side === "starboard" ? "text-stbd" : "";
  const label = widget.label ?? m.def?.short ?? widget.metric ?? "?";
  return (
    <div
      className={cx("cq relative flex h-full min-h-[92px] flex-col rounded-2xl border bg-card px-3 pb-2 pt-2.5", stale ? "border-warn/50" : "border-border")}
      data-metric={widget.metric}
      data-availability={m.availability}
      title={m.def ? `${m.def.label}${m.reason ? ` — ${m.reason}` : ""}` : undefined}
    >
      <div className="flex items-baseline gap-2">
        <span className="text-[12px] font-bold uppercase tracking-[0.12em] text-muted-foreground">{label}</span>
        {m.def?.reference && <span className="text-[10px] font-semibold text-faint">{m.def.reference === "true" ? "TRUE" : "MAG"}</span>}
        <span className="ml-auto text-[12px] font-semibold text-muted-foreground">{f?.unit ?? unitFor(m.def?.quantity)}</span>
      </div>
      <div className="flex flex-1 items-center justify-center">
        {f && (live || stale) ? (
          <span className={cx("inst-value tnum", stale ? "text-muted-foreground line-through decoration-warn/60 decoration-2" : sideColor || "text-foreground")}>
            {f.qualifier && f.side ? <span className="mr-1 text-[0.5em] align-middle font-bold">{f.qualifier}</span> : null}
            {f.text}
            {f.qualifier && !f.side ? <span className="ml-0.5 text-[0.4em] text-muted-foreground">{f.qualifier}</span> : null}
          </span>
        ) : (
          <span className="inst-value text-faint">{PLACEHOLDER[m.availability] ?? "—"}</span>
        )}
      </div>
      {!compact && (
        <div className="flex min-h-4 items-center gap-2 text-[11px] text-faint">
          <AvailabilityTag availability={m.availability} ageSec={m.ageSec} compact />
          {live && <span className="truncate">{m.feed === "demo" ? "Demo" : m.sourceLabel}</span>}
        </div>
      )}
    </div>
  );
}

function unitFor(q: string | undefined): string {
  switch (q) {
    case "speed":
      return "kn";
    case "depth":
    case "distance":
      return "m";
    case "temperature":
      return "°C";
    case "ratio":
      return "%";
    case "voltage":
      return "V";
    case "current":
      return "A";
    case "power":
      return "W";
    case "bearing":
    case "relativeAngle":
      return "°";
    default:
      return "";
  }
}
