/**
 * James building blocks on top of shadcn/ui (src/components/ui). Pages use
 * these for consistent marine-specific behaviour (touch sizes, availability
 * tags, demo labelling); generic controls come straight from shadcn.
 */
import type { ComponentProps, ReactNode } from "react";
import type { Availability } from "@james/marine";
import { formatAge } from "@james/marine";
import { cn } from "@/lib/utils";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button as UIButton } from "@/components/ui/button";
import { Card as UICard, CardAction, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import { Sheet as UISheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Switch } from "@/components/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

/** @deprecated use `cn` from "@/lib/utils" */
export const cx = cn;

type Tone = "demo" | "warn" | "crit" | "ok";

export function Card({
  title,
  icon,
  action,
  children,
  className,
  contentClassName,
  tone,
}: {
  title?: ReactNode;
  icon?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
  contentClassName?: string;
  tone?: Tone;
}) {
  return (
    <UICard
      className={cn(
        "gap-4 py-4 shadow-none",
        tone === "demo" && "border-demo/50",
        tone === "warn" && "border-warn/60",
        tone === "crit" && "border-destructive",
        tone === "ok" && "border-ok/40",
        className,
      )}
    >
      {(title || action) && (
        <CardHeader className="px-4">
          <CardTitle className="flex items-center gap-2 text-[13px] font-semibold uppercase tracking-[0.08em] text-muted-foreground">
            {icon && <span className="text-muted-foreground [&_svg]:size-4">{icon}</span>}
            {title}
          </CardTitle>
          {action && <CardAction className="flex items-center gap-2">{action}</CardAction>}
        </CardHeader>
      )}
      <CardContent className={cn("px-4", contentClassName)}>{children}</CardContent>
    </UICard>
  );
}

const VARIANT = { primary: "default", outline: "outline", ghost: "ghost", danger: "destructive", secondary: "secondary" } as const;
const SIZE = { sm: "sm", md: "default", lg: "lg" } as const;

type BtnProps = Omit<ComponentProps<typeof UIButton>, "variant" | "size"> & { variant?: keyof typeof VARIANT; size?: keyof typeof SIZE };

/** shadcn Button with James variant names and touch-sized defaults. */
export function Button({ variant = "outline", size = "md", type = "button", ...rest }: BtnProps) {
  return <UIButton type={type} variant={VARIANT[variant]} size={SIZE[size]} {...rest} />;
}

/** Square icon button with an accessible name and a tooltip. */
export function IconButton({
  label,
  children,
  active,
  className,
  size = "md",
  ...rest
}: Omit<ComponentProps<"button">, "children"> & { label: string; active?: boolean; children: ReactNode; size?: "sm" | "md" }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <UIButton
          type="button"
          variant="outline"
          size={size === "sm" ? "icon-sm" : "icon"}
          aria-label={label}
          aria-pressed={active}
          className={cn(active && "border-primary bg-primary/15 text-primary hover:bg-primary/20 hover:text-primary dark:border-primary dark:bg-primary/15", className)}
          {...rest}
        >
          {children}
        </UIButton>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

/** Single-choice segmented control (shadcn ToggleGroup). Never deselects. */
export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
  size = "md",
  className,
}: {
  value: T;
  options: { value: T; label: ReactNode }[];
  onChange: (v: T) => void;
  label: string;
  size?: "sm" | "md";
  className?: string;
}) {
  return (
    <ToggleGroup
      type="single"
      variant="outline"
      size={size === "sm" ? "sm" : "default"}
      value={value}
      onValueChange={(v) => v && onChange(v as T)}
      aria-label={label}
      className={cn("flex-wrap bg-muted/40", className)}
    >
      {options.map((o) => (
        <ToggleGroupItem
          key={o.value}
          value={o.value}
          className="font-medium text-muted-foreground data-[state=on]:bg-primary/15 data-[state=on]:text-primary"
        >
          {o.label}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

/** A labelled switch row (shadcn Switch + Label). */
export function Toggle({ checked, onChange, label, description, id }: { checked: boolean; onChange: (v: boolean) => void; label: string; description?: string; id?: string }) {
  const sid = id ?? `sw-${label.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
  return (
    <div className="flex min-h-12 items-center gap-4">
      <Label htmlFor={sid} className="flex flex-1 cursor-pointer flex-col items-start gap-0.5">
        <span className="text-sm font-medium">{label}</span>
        {description && <span className="text-xs font-normal text-muted-foreground">{description}</span>}
      </Label>
      <Switch id={sid} checked={checked} onCheckedChange={onChange} aria-label={label} />
    </div>
  );
}

const AV: Record<Availability, { label: string; cls: string }> = {
  live: { label: "Live", cls: "text-ok" },
  stale: { label: "Stale", cls: "text-warn" },
  unavailable: { label: "No data", cls: "text-muted-foreground" },
  invalid: { label: "Invalid", cls: "text-warn" },
  waiting: { label: "Waiting", cls: "text-muted-foreground" },
  not_configured: { label: "Not configured", cls: "text-faint" },
};

export function AvailabilityTag({ availability, ageSec, compact }: { availability: Availability; ageSec: number | null; compact?: boolean }) {
  const a = AV[availability];
  const age = availability === "stale" && ageSec !== null ? ` · ${formatAge(ageSec)}` : "";
  return (
    <span className={cn("inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider", a.cls)}>
      <Dot state={availability === "live" ? "ok" : availability === "stale" || availability === "invalid" ? "warn" : "off"} />
      {compact && availability === "live" ? null : a.label + age}
    </span>
  );
}

export function Dot({ state, pulse }: { state: "ok" | "warn" | "crit" | "off" | "demo"; pulse?: boolean }) {
  const color = { ok: "bg-ok", warn: "bg-warn", crit: "bg-destructive", off: "bg-faint", demo: "bg-demo" }[state];
  return (
    <span className="relative inline-flex size-2 shrink-0">
      {pulse && <span className={cn("absolute inline-flex h-full w-full animate-ping rounded-full opacity-60", color)} />}
      <span className={cn("relative inline-flex size-2 rounded-full", color)} />
    </span>
  );
}

const PILL = {
  neutral: "border-border-strong text-muted-foreground",
  ok: "border-ok/50 text-ok",
  warn: "border-warn/60 bg-warn/10 text-warn",
  crit: "border-destructive bg-destructive/10 text-destructive",
  demo: "border-demo bg-demo-bg text-demo",
  accent: "border-primary/60 text-primary",
} as const;

/** Status label (shadcn Badge, outline). */
export function Pill({ children, tone = "neutral", className }: { children: ReactNode; tone?: keyof typeof PILL; className?: string }) {
  return (
    <Badge variant="outline" className={cn("gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-wider", PILL[tone], className)}>
      {children}
    </Badge>
  );
}

export function DemoBadge({ className }: { className?: string }) {
  return (
    <Pill tone="demo" className={className}>
      <Dot state="demo" /> Demo data
    </Pill>
  );
}

/** Side or bottom panel (shadcn Sheet, Radix Dialog: focus trap, Escape, scroll lock). */
export function Sheet({
  open,
  onClose,
  title,
  description,
  children,
  side = "right",
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  children: ReactNode;
  side?: "right" | "bottom";
}) {
  return (
    <UISheet open={open} onOpenChange={(o) => !o && onClose()}>
      <SheetContent
        side={side}
        className={cn("gap-0 bg-card", side === "right" ? "w-full sm:max-w-md" : "max-h-[85vh] rounded-t-2xl")}
      >
        <SheetHeader className="border-b px-5 py-4">
          <SheetTitle>{title}</SheetTitle>
          <SheetDescription className={description ? undefined : "sr-only"}>{description ?? title}</SheetDescription>
        </SheetHeader>
        <div className="scroll-thin safe-b flex-1 overflow-y-auto p-5">{children}</div>
      </SheetContent>
    </UISheet>
  );
}

export function KeyValue({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-b border-border/60 py-2 last:border-0">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="tnum text-right text-sm font-medium">{children}</dd>
    </div>
  );
}

export function EmptyState({ icon, title, children }: { icon?: ReactNode; title: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed px-4 py-6 text-center">
      {icon && <span className="text-faint">{icon}</span>}
      <p className="text-sm font-medium text-muted-foreground">{title}</p>
      {children && <p className="max-w-sm text-xs text-faint">{children}</p>}
    </div>
  );
}

const ALERT = {
  neutral: "border-border bg-muted/60 text-foreground",
  ok: "border-ok/40 bg-ok/10 text-ok",
  warn: "border-warn/50 bg-warn/10 text-warn",
  crit: "border-destructive/60 bg-destructive/15 text-destructive",
  demo: "border-demo/50 bg-demo-bg text-demo",
} as const;

/**
 * Persistent status banner (shadcn Alert). Uses role="status" rather than
 * "alert": it is always on screen, so a change must not interrupt a screen
 * reader every time a value refreshes.
 */
export function StatusAlert({
  tone = "neutral",
  icon,
  title,
  children,
  className,
  ...rest
}: Omit<ComponentProps<"div">, "title"> & { tone?: keyof typeof ALERT; icon?: ReactNode; title: ReactNode; children?: ReactNode }) {
  return (
    <Alert role="status" className={cn("rounded-xl", ALERT[tone], className)} {...rest}>
      {icon}
      <AlertTitle className="line-clamp-none font-semibold">{title}</AlertTitle>
      {children && <AlertDescription className="text-current opacity-85">{children}</AlertDescription>}
    </Alert>
  );
}

/** Labelled bar (shadcn Progress) for storage, memory, tanks and state of charge. */
export function Meter({
  label,
  value,
  pct,
  warnAbove,
  warnBelow,
  className,
}: {
  label: ReactNode;
  value: ReactNode;
  pct: number | null;
  warnAbove?: number;
  warnBelow?: number;
  className?: string;
}) {
  const warn = pct !== null && ((warnAbove !== undefined && pct > warnAbove) || (warnBelow !== undefined && pct < warnBelow));
  return (
    <div className={cn("flex flex-col gap-1.5 border-b border-border/60 py-2 last:border-0", className)}>
      <div className="flex items-baseline justify-between gap-4">
        <dt className="text-sm text-muted-foreground">{label}</dt>
        <dd className={cn("tnum text-right text-sm font-medium", warn && "text-warn")}>{value}</dd>
      </div>
      {pct !== null && <Progress value={Math.max(0, Math.min(100, pct))} aria-hidden className="h-1.5" indicatorClassName={warn ? "bg-warn" : "bg-primary/80"} />}
    </div>
  );
}

/** Placeholder rows while a card loads (shadcn Skeleton). */
export function LoadingRows({ rows = 4 }: { rows?: number }) {
  return (
    <div className="flex flex-col gap-3 py-1" aria-busy="true" aria-label="Loading">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex items-center justify-between gap-4">
          <Skeleton className="h-4 w-1/3" />
          <Skeleton className="h-4 w-1/4" />
        </div>
      ))}
    </div>
  );
}
