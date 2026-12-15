/**
 * Site chrome shared by the client-rendered pages (home, privacy) and the
 * server-rendered pages (story, roadmap, journal). Keep it free of browser APIs.
 * The server-rendered pages ship no client JavaScript, so only static shadcn
 * markup (buttonVariants, Badge, Card) belongs here — no Radix behaviour.
 */
import type * as React from "react";
import { buttonVariants } from "@james/ui/button";
import { Card } from "@james/ui/card";
import { cn } from "@james/ui/utils";

type CtaKind = "primary" | "outline" | "on-dark";

/** Link styled as a shadcn button. Sizes keep the 44 px minimum tap target. */
export function cta(kind: CtaKind = "primary", size: "default" | "lg" = "default"): string {
  return cn(
    buttonVariants({ variant: kind === "primary" ? "default" : "outline", size: size === "lg" ? "lg" : "default" }),
    size === "lg" ? "h-12 px-[22px] text-[1.05rem]" : "h-11 px-[18px]",
    "rounded-xl font-semibold",
    kind === "primary" && "text-primary-foreground hover:bg-[#0b5553] hover:text-primary-foreground",
    kind === "outline" && "border-primary bg-transparent text-primary shadow-none hover:bg-accent hover:text-primary",
    kind === "on-dark" && "border-white/50 bg-transparent text-white shadow-none hover:border-white/70 hover:bg-white/10 hover:text-white",
  );
}

/**
 * The site's card: a shadcn Card laid out as a block (not flex) so the page's
 * typography spacing still collapses as before. `s-card` keeps the descendant
 * text rules from site.css.
 */
export const siteCardClass = "s-card block min-w-0 rounded-2xl p-5 shadow-xs";

export function SiteCard({ className, ...props }: React.ComponentProps<"div">) {
  return <Card className={cn(siteCardClass, className)} {...props} />;
}

/** Card styling for elements other than a div (article, li). */
export function cardClass(...extra: (string | false | undefined)[]): string {
  return cn("flex-col rounded-xl border bg-card text-card-foreground", siteCardClass, ...extra);
}

export function Logo() {
  return (
    <a className="s-logo" href="/" aria-label="James by Rumbline, home">
      <svg viewBox="0 0 64 64" width="34" height="34" aria-hidden="true">
        <rect width="64" height="64" rx="14" fill="#12304d" />
        <path d="M18 40c6 5 22 5 28 0" stroke="#4fd1c5" strokeWidth="4" fill="none" strokeLinecap="round" />
        <path d="M34 12v22H20z" fill="#f7f4ee" />
        <path d="M36 16v18h10z" fill="#4fd1c5" />
      </svg>
      <span>
        <strong>James</strong>
        <small>by Rumbline</small>
      </span>
    </a>
  );
}

export type NavKey = "home" | "story" | "roadmap" | "journal" | "privacy" | null;

const NAV: { key: Exclude<NavKey, null | "home" | "privacy">; href: string; label: string }[] = [
  { key: "story", href: "/our-story", label: "Our story" },
  { key: "roadmap", href: "/roadmap", label: "Roadmap" },
  { key: "journal", href: "/blog", label: "Journal" },
];

export function SiteHeader({ current = null }: { current?: NavKey }) {
  return (
    <>
      <a href="#main" className="s-skip">
        Skip to content
      </a>
      <header className="s-nav">
        <Logo />
        <nav aria-label="Main">
          {NAV.map((n) => (
            <a key={n.key} href={n.href} aria-current={current === n.key ? "page" : undefined}>
              {n.label}
            </a>
          ))}
          <a href="/demo/" className={cn(cta("on-dark"), "h-[38px] px-3.5 text-[0.98rem] text-white")}>
            Explore the demo
          </a>
        </nav>
      </header>
    </>
  );
}

export function Footer() {
  return (
    <footer className="s-footer">
      <div className="s-wrap s-footer-grid">
        <div>
          <strong>James</strong> — A Rumbline product
          <br />
          <span>In early development. The current version is a read-only preview.</span>
        </div>
        <nav aria-label="Footer">
          <a href="/demo/">Demo</a>
          <a href="/our-story">Our story</a>
          <a href="/roadmap">Roadmap</a>
          <a href="/blog">Journal</a>
          <a href="/#waitlist">Waiting list</a>
          <a href="/privacy/">Privacy</a>
        </nav>
      </div>
    </footer>
  );
}

const DATE_FORMAT = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

/** "1 December 2026" — deterministic (UTC) so server and browser render the same text. */
export function formatDate(iso: string): string {
  const t = Date.parse(iso.length === 10 ? `${iso}T00:00:00Z` : iso);
  return Number.isFinite(t) ? DATE_FORMAT.format(t) : iso;
}
