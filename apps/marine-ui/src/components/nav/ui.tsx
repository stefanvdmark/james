/** Small building blocks for the Navigation view (touch-sized, no hover dependence). */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { AlertTriangle, CheckCircle2, CircleHelp, Info, Loader2, X, XCircle } from "lucide-react";
import type { NavCommandResult } from "@james/marine";
import { Button, cx } from "../common";

/** Docked side panel (tablet/desktop) or non-modal bottom sheet (phone). The chart stays usable. */
export function NavPanel({ title, wide, onClose, children, actions }: { title: string; wide: boolean; onClose: () => void; children: ReactNode; actions?: ReactNode }) {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    ref.current?.focus();
  }, [title]);
  return (
    <aside
      ref={ref}
      tabIndex={-1}
      aria-label={title}
      className={cx(
        "flex min-h-0 flex-col bg-card outline-none",
        wide
          ? "w-[min(400px,42vw)] shrink-0 border-l border-border"
          : "absolute inset-x-0 bottom-0 z-20 max-h-[min(70dvh,640px)] rounded-t-2xl border-t border-border shadow-2xl",
      )}
    >
      {!wide && <div className="mx-auto mt-2 h-1.5 w-10 shrink-0 rounded-full bg-border" aria-hidden />}
      <div className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-3">
        <h2 className="min-w-0 flex-1 truncate text-[15px] font-semibold">{title}</h2>
        {actions}
        <button type="button" aria-label={`Close ${title}`} onClick={onClose} className="-mr-1 inline-flex size-11 items-center justify-center rounded-lg text-muted-foreground active:bg-muted">
          <X size={20} />
        </button>
      </div>
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto overscroll-contain p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">{children}</div>
    </aside>
  );
}

const OUTCOME = {
  confirmed: { icon: CheckCircle2, tone: "border-ok/40 bg-ok/10 text-ok", label: "Confirmed by OpenCPN" },
  ready: { icon: Info, tone: "border-border bg-muted/60 text-foreground", label: "Ready" },
  requested: { icon: Info, tone: "border-border bg-muted/60 text-foreground", label: "Requested" },
  fallback: { icon: CircleHelp, tone: "border-primary/40 bg-primary/10 text-foreground", label: "Do this in OpenCPN" },
  failed: { icon: XCircle, tone: "border-destructive/60 bg-destructive/15 text-destructive", label: "Not done" },
  unknown: { icon: AlertTriangle, tone: "border-warn/50 bg-warn/10 text-warn", label: "Outcome unknown" },
} as const;

/** Shows a command result exactly as the server classified it. */
export function ResultNote({ result, onDismiss, children }: { result: NavCommandResult; onDismiss?: () => void; children?: ReactNode }) {
  const o = OUTCOME[result.outcome];
  const Icon = o.icon;
  return (
    <div role="status" className={cx("rounded-xl border p-3 text-sm", o.tone)}>
      <div className="flex items-start gap-2">
        <Icon size={18} className="mt-0.5 shrink-0" />
        <div className="min-w-0 flex-1">
          <p className="text-[11px] font-semibold uppercase tracking-wider opacity-80">{o.label}</p>
          <p className="mt-0.5 text-foreground">{result.message}</p>
          {result.instructions && (
            <ol className="mt-2 list-decimal space-y-1 pl-5 text-foreground/90">
              {result.instructions.map((s) => (
                <li key={s}>{s}</li>
              ))}
            </ol>
          )}
          {children}
        </div>
        {onDismiss && (
          <button type="button" aria-label="Dismiss" onClick={onDismiss} className="-m-1 inline-flex size-9 shrink-0 items-center justify-center rounded-lg opacity-70 active:bg-muted">
            <X size={16} />
          </button>
        )}
      </div>
    </div>
  );
}

/** Button that runs an async action once at a time (no repeated submissions). */
export function ActionButton({
  onRun,
  children,
  variant = "outline",
  disabled,
  className,
  size = "md",
}: {
  onRun: () => Promise<unknown>;
  children: ReactNode;
  variant?: "primary" | "outline" | "danger" | "secondary" | "ghost";
  disabled?: boolean;
  className?: string;
  size?: "sm" | "md" | "lg";
}) {
  const [busy, setBusy] = useState(false);
  return (
    <Button
      variant={variant}
      size={size}
      className={cx("min-h-11", className)}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      onClick={async () => {
        if (busy) return;
        setBusy(true);
        try {
          await onRun();
        } finally {
          setBusy(false);
        }
      }}
    >
      {busy && <Loader2 size={16} className="animate-spin" />}
      {children}
    </Button>
  );
}

/** In-panel confirmation step (explicit, read-back style). */
export function ConfirmBox({ title, children, confirmLabel, danger, onConfirm, onCancel }: { title: string; children: ReactNode; confirmLabel: string; danger?: boolean; onConfirm: () => Promise<unknown>; onCancel: () => void }) {
  return (
    <div className={cx("rounded-xl border p-3", danger ? "border-warn/60 bg-warn/5" : "border-primary/40 bg-primary/5")} role="group" aria-label={title}>
      <p className="font-semibold">{title}</p>
      <div className="mt-2 space-y-2 text-sm text-muted-foreground">{children}</div>
      <div className="mt-3 flex gap-2">
        <Button className="min-h-11 flex-1" onClick={onCancel}>
          Cancel
        </Button>
        <ActionButton variant={danger ? "danger" : "primary"} className="flex-1" onRun={onConfirm}>
          {confirmLabel}
        </ActionButton>
      </div>
    </div>
  );
}

export function Row({ label, children, tone }: { label: ReactNode; children: ReactNode; tone?: "warn" | "muted" }) {
  return (
    <div className="flex items-baseline justify-between gap-3 border-b border-border/60 py-2 last:border-0">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className={cx("tnum text-right text-sm font-medium", tone === "warn" && "text-warn", tone === "muted" && "text-muted-foreground")}>{children}</dd>
    </div>
  );
}

export function SectionTitle({ children }: { children: ReactNode }) {
  return <h3 className="mb-1 mt-4 text-[12px] font-semibold uppercase tracking-[0.08em] text-muted-foreground first:mt-0">{children}</h3>;
}
