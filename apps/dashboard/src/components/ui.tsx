import type * as React from "react";
import type { ReactNode } from "react";
import { QUALITY_LABEL, type Quality, type Severity } from "@james/shared";
import { Badge } from "@james/ui/badge";
import { Card } from "@james/ui/card";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@james/ui/collapsible";
import { ChevronDownIcon } from "@james/ui/icons";
import { cn } from "@james/ui/utils";

type IconName = "check" | "alert" | "alarm" | "info" | "clock" | "plug" | "sun" | "battery" | "drop" | "thermo" | "anchor" | "bolt" | "wifi-off" | "question" | "arrow";

const PATHS: Record<IconName, ReactNode> = {
  check: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  alert: (
    <>
      <path d="M12 3.5l9.5 16.5h-19z" />
      <path d="M12 10v4.5M12 17.4v.1" />
    </>
  ),
  alarm: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v6M12 16.4v.1" />
    </>
  ),
  info: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v5.5M12 7.6v.1" />
    </>
  ),
  clock: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </>
  ),
  plug: <path d="M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0zM12 17v4" />,
  sun: (
    <>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2.5v2M12 19.5v2M4.6 4.6L6 6M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4L6 18M18 6l1.4-1.4" />
    </>
  ),
  battery: (
    <>
      <rect x="3" y="7" width="16" height="10" rx="2" />
      <path d="M21 10.5v3" />
    </>
  ),
  drop: <path d="M12 3s6 6.6 6 11a6 6 0 0 1-12 0c0-4.4 6-11 6-11z" />,
  thermo: <path d="M10 14.5V5a2 2 0 0 1 4 0v9.5a4 4 0 1 1-4 0z" />,
  anchor: (
    <>
      <circle cx="12" cy="5" r="2" />
      <path d="M12 7v14M8 11h8M4 14a8 8 0 0 0 16 0" />
    </>
  ),
  bolt: <path d="M13 2.5L5 13.5h6l-1 8 8-11h-6z" />,
  "wifi-off": <path d="M3 3l18 18M8.5 12.5a5 5 0 0 1 3-1.4M5 9a10 10 0 0 1 4-2.4M15.5 7.4A10 10 0 0 1 19 9M12 18v.1" />,
  question: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.7.3-1 .9-1 1.7M12 16.6v.1" />
    </>
  ),
  arrow: <path d="M4 12h15M14 6l6 6-6 6" />,
};

export function Icon({ name, size = 16, label }: { name: IconName; size?: number; label?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      focusable="false"
    >
      {PATHS[name]}
    </svg>
  );
}

type BadgeTone = "ok" | "warn" | "danger" | "info" | "neutral";

const QUALITY_ICON: Record<Quality, IconName> = { ok: "check", stale: "clock", unavailable: "alert", missing: "question" };
const QUALITY_TONE: Record<Quality, BadgeTone> = { ok: "ok", stale: "warn", unavailable: "warn", missing: "neutral" };

/** A status label (shadcn Badge). Status is always conveyed with text and an icon, never colour alone. */
export function StatusBadge({ tone, icon, children, className }: { tone: BadgeTone; icon?: IconName; children: ReactNode; className?: string }) {
  return (
    <Badge variant={tone} className={cn("gap-1.5 text-[0.78rem] leading-snug", className)}>
      {icon && <Icon name={icon} size={12} />}
      {children}
    </Badge>
  );
}

export function QualityBadge({ quality, compact = false }: { quality: Quality; compact?: boolean }) {
  return (
    <StatusBadge tone={QUALITY_TONE[quality]} icon={QUALITY_ICON[quality]}>
      {compact && quality === "ok" ? "Live" : QUALITY_LABEL[quality]}
    </StatusBadge>
  );
}

const SEVERITY_LABEL: Record<Severity, string> = { alarm: "Alarm", warning: "Warning", notice: "Notice", info: "Info" };
const SEVERITY_ICON: Record<Severity, IconName> = { alarm: "alarm", warning: "alert", notice: "info", info: "info" };
const SEVERITY_TONE: Record<Severity, BadgeTone> = { alarm: "danger", warning: "warn", notice: "info", info: "neutral" };

export function SeverityBadge({ severity }: { severity: Severity }) {
  return (
    <StatusBadge tone={SEVERITY_TONE[severity]} icon={SEVERITY_ICON[severity]}>
      {SEVERITY_LABEL[severity]}
    </StatusBadge>
  );
}

export function SimTag() {
  return (
    <Badge variant="simulated" className="text-[0.78rem] leading-snug">
      Simulated
    </Badge>
  );
}

/** Section heading inside a dashboard page. */
export function SectionTitle({ children, id }: { children: ReactNode; id?: string }) {
  return (
    <h2 id={id} className="mt-6 mb-2.5 text-base font-bold">
      {children}
    </h2>
  );
}

/** Small uppercase-free card heading used across dashboard cards. */
export function CardHeading({ children, as: As = "h3", id }: { children: ReactNode; as?: "h2" | "h3"; id?: string }) {
  return (
    <As id={id} className="m-0 mb-1.5 text-[0.95rem] font-semibold text-muted-foreground">
      {children}
    </As>
  );
}

/** A dashboard card (shadcn Card with the dashboard's padding). */
export function Panel({ className, ...props }: React.ComponentProps<typeof Card>) {
  return <Card className={cn("min-w-0 gap-0 rounded-xl p-4 shadow-sm", className)} {...props} />;
}

/** Show/hide section (shadcn Collapsible) with a chevron trigger. */
export function Disclosure({ summary, children, className, triggerClassName }: { summary: ReactNode; children: ReactNode; className?: string; triggerClassName?: string }) {
  return (
    <Collapsible className={cn("group/disclosure", className)}>
      <CollapsibleTrigger
        className={cn(
          "inline-flex cursor-pointer items-center gap-1.5 rounded-md py-1 text-left font-semibold text-primary hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none",
          triggerClassName,
        )}
      >
        <ChevronDownIcon className="size-4 -rotate-90 transition-transform group-data-[state=open]/disclosure:rotate-0" />
        {summary}
      </CollapsibleTrigger>
      <CollapsibleContent className="data-[state=closed]:animate-collapsible-up data-[state=open]:animate-collapsible-down overflow-hidden">{children}</CollapsibleContent>
    </Collapsible>
  );
}

/** Pressed-state toggle buttons in a row (scenario picker, event filter). Keeps button semantics with aria-pressed. */
export function ToggleRow({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    <div role="group" aria-label={label} className={cn("flex flex-wrap gap-1.5", className)}>
      {children}
    </div>
  );
}

export const toggleButtonClass =
  "h-9 rounded-full px-3.5 text-[0.9rem] font-medium aria-pressed:border-navy-soft aria-pressed:bg-navy-soft aria-pressed:text-white aria-pressed:hover:bg-navy-soft aria-pressed:hover:text-white";

export type { IconName };

export function BrandMark() {
  return (
    <svg className="j-brand-mark" viewBox="0 0 64 64" aria-hidden="true" focusable="false">
      <rect width="64" height="64" rx="14" fill="#12304d" />
      <path d="M18 40c6 5 22 5 28 0" stroke="#4fd1c5" strokeWidth="4" fill="none" strokeLinecap="round" />
      <path d="M34 12v22H20z" fill="#f7f4ee" />
      <path d="M36 16v18h10z" fill="#4fd1c5" />
    </svg>
  );
}
