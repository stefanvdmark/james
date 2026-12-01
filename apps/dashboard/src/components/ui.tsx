import type { ReactNode } from "react";
import { QUALITY_LABEL, type Quality, type Severity } from "@james/shared";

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

const QUALITY_ICON: Record<Quality, IconName> = { ok: "check", stale: "clock", unavailable: "alert", missing: "question" };

/** Status is always conveyed with text and an icon, never colour alone. */
export function QualityBadge({ quality, compact = false }: { quality: Quality; compact?: boolean }) {
  return (
    <span className={`j-badge j-q-${quality}`}>
      <Icon name={QUALITY_ICON[quality]} size={12} />
      {compact && quality === "ok" ? "Live" : QUALITY_LABEL[quality]}
    </span>
  );
}

const SEVERITY_LABEL: Record<Severity, string> = { alarm: "Alarm", warning: "Warning", notice: "Notice", info: "Info" };
const SEVERITY_ICON: Record<Severity, IconName> = { alarm: "alarm", warning: "alert", notice: "info", info: "info" };

export function SeverityBadge({ severity }: { severity: Severity }) {
  return (
    <span className={`j-badge j-sev-${severity}`}>
      <Icon name={SEVERITY_ICON[severity]} size={12} />
      {SEVERITY_LABEL[severity]}
    </span>
  );
}

export function SimTag() {
  return <span className="j-badge j-tag-sim">Simulated</span>;
}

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
