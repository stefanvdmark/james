import { useEffect, useRef, type ButtonHTMLAttributes, type ReactNode } from "react";
import { X } from "lucide-react";
import type { Availability } from "@james/marine";
import { formatAge } from "@james/marine";

export function cx(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(" ");
}

export function Card({ title, icon, action, children, className, tone }: { title?: ReactNode; icon?: ReactNode; action?: ReactNode; children: ReactNode; className?: string; tone?: "demo" | "warn" | "crit" }) {
  return (
    <section
      className={cx(
        "rounded-2xl border bg-surface p-4 shadow-[0_1px_0_rgba(255,255,255,0.03)_inset]",
        tone === "demo" ? "border-demo/50" : tone === "warn" ? "border-warn/60" : tone === "crit" ? "border-crit" : "border-line",
        className,
      )}
    >
      {(title || action) && (
        <header className="mb-3 flex items-center gap-2">
          {icon && <span className="text-muted">{icon}</span>}
          <h2 className="text-[13px] font-semibold uppercase tracking-[0.08em] text-muted">{title}</h2>
          <div className="ml-auto flex items-center gap-2">{action}</div>
        </header>
      )}
      {children}
    </section>
  );
}

type BtnProps = ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "ghost" | "outline" | "danger"; size?: "sm" | "md" | "lg" };
export function Button({ variant = "outline", size = "md", className, ...rest }: BtnProps) {
  return (
    <button
      type="button"
      {...rest}
      className={cx(
        "inline-flex select-none items-center justify-center gap-2 rounded-xl font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40",
        size === "sm" ? "min-h-9 px-3 text-sm" : size === "lg" ? "min-h-14 px-5 text-base" : "min-h-11 px-4 text-sm",
        variant === "primary" && "bg-accent text-accent-fg hover:brightness-110",
        variant === "outline" && "border border-line-strong bg-surface-2 text-fg hover:bg-raised",
        variant === "ghost" && "text-fg hover:bg-surface-2",
        variant === "danger" && "border border-crit/60 bg-crit/10 text-crit",
        className,
      )}
    />
  );
}

export function IconButton({ label, children, active, className, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string; active?: boolean }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={active}
      {...rest}
      className={cx(
        "inline-flex h-11 min-w-11 items-center justify-center rounded-xl border text-fg transition-colors disabled:opacity-40",
        active ? "border-accent bg-accent/15 text-accent" : "border-line bg-surface-2 hover:bg-raised",
        className,
      )}
    >
      {children}
    </button>
  );
}

export function Segmented<T extends string>({ value, options, onChange, label, size = "md" }: { value: T; options: { value: T; label: ReactNode }[]; onChange: (v: T) => void; label: string; size?: "sm" | "md" }) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex flex-wrap rounded-xl border border-line bg-surface-2 p-1">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          onClick={() => onChange(o.value)}
          className={cx(
            "rounded-lg font-medium transition-colors",
            size === "sm" ? "min-h-8 px-2.5 text-xs" : "min-h-10 px-3.5 text-sm",
            value === o.value ? "bg-raised text-fg shadow ring-1 ring-line-strong" : "text-muted hover:text-fg",
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Toggle({ checked, onChange, label, description }: { checked: boolean; onChange: (v: boolean) => void; label: string; description?: string }) {
  return (
    <label className="flex min-h-12 cursor-pointer items-center gap-4">
      <span className="flex-1">
        <span className="block text-sm font-medium">{label}</span>
        {description && <span className="block text-xs text-muted">{description}</span>}
      </span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        onClick={() => onChange(!checked)}
        className={cx("relative h-7 w-12 shrink-0 rounded-full border transition-colors", checked ? "border-accent bg-accent" : "border-line-strong bg-surface-2")}
      >
        <span className={cx("absolute top-0.5 h-5.5 w-5.5 rounded-full bg-fg transition-all", checked ? "left-[22px] bg-accent-fg" : "left-0.5")} />
      </button>
    </label>
  );
}

const AV: Record<Availability, { label: string; cls: string }> = {
  live: { label: "Live", cls: "text-ok" },
  stale: { label: "Stale", cls: "text-warn" },
  unavailable: { label: "No data", cls: "text-muted" },
  invalid: { label: "Invalid", cls: "text-warn" },
  waiting: { label: "Waiting", cls: "text-muted" },
  not_configured: { label: "Not configured", cls: "text-faint" },
};

export function AvailabilityTag({ availability, ageSec, compact }: { availability: Availability; ageSec: number | null; compact?: boolean }) {
  const a = AV[availability];
  const age = availability === "stale" && ageSec !== null ? ` · ${formatAge(ageSec)}` : "";
  return (
    <span className={cx("inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider", a.cls)}>
      <Dot state={availability === "live" ? "ok" : availability === "stale" || availability === "invalid" ? "warn" : "off"} />
      {compact && availability === "live" ? null : a.label + age}
    </span>
  );
}

export function Dot({ state, pulse }: { state: "ok" | "warn" | "crit" | "off" | "demo"; pulse?: boolean }) {
  const color = { ok: "bg-ok", warn: "bg-warn", crit: "bg-crit", off: "bg-faint", demo: "bg-demo" }[state];
  return (
    <span className="relative inline-flex h-2 w-2">
      {pulse && <span className={cx("absolute inline-flex h-full w-full animate-ping rounded-full opacity-60", color)} />}
      <span className={cx("relative inline-flex h-2 w-2 rounded-full", color)} />
    </span>
  );
}

export function Pill({ children, tone = "neutral", className }: { children: ReactNode; tone?: "neutral" | "ok" | "warn" | "crit" | "demo" | "accent"; className?: string }) {
  const t = {
    neutral: "border-line-strong text-muted",
    ok: "border-ok/50 text-ok",
    warn: "border-warn/60 text-warn bg-warn/10",
    crit: "border-crit text-crit bg-crit/10",
    demo: "border-demo text-demo bg-demo-bg",
    accent: "border-accent/60 text-accent",
  }[tone];
  return <span className={cx("inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-wider", t, className)}>{children}</span>;
}

export function DemoBadge({ className }: { className?: string }) {
  return (
    <Pill tone="demo" className={className}>
      <Dot state="demo" /> Demo data
    </Pill>
  );
}

export function Sheet({ open, onClose, title, children, side = "right" }: { open: boolean; onClose: () => void; title: string; children: ReactNode; side?: "right" | "bottom" }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    ref.current?.focus();
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex" role="dialog" aria-modal="true" aria-label={title}>
      <button type="button" aria-label="Close" className="absolute inset-0 bg-black/55" onClick={onClose} />
      <div
        ref={ref}
        tabIndex={-1}
        className={cx(
          "relative z-10 flex flex-col border-line bg-surface shadow-2xl outline-none",
          side === "right" ? "ml-auto h-full w-full max-w-md border-l" : "mt-auto max-h-[85vh] w-full rounded-t-3xl border-t",
        )}
      >
        <header className="flex items-center gap-3 border-b border-line px-5 py-3">
          <h2 className="text-base font-semibold">{title}</h2>
          <IconButton label="Close" className="ml-auto" onClick={onClose}>
            <X size={18} />
          </IconButton>
        </header>
        <div className="scroll-thin flex-1 overflow-y-auto p-5 safe-b">{children}</div>
      </div>
    </div>
  );
}

export function KeyValue({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-b border-line/60 py-2 last:border-0">
      <dt className="text-sm text-muted">{label}</dt>
      <dd className="tnum text-right text-sm font-medium">{children}</dd>
    </div>
  );
}

export function EmptyState({ icon, title, children }: { icon?: ReactNode; title: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-line px-4 py-6 text-center">
      {icon && <span className="text-faint">{icon}</span>}
      <p className="text-sm font-medium text-muted">{title}</p>
      {children && <p className="max-w-sm text-xs text-faint">{children}</p>}
    </div>
  );
}
