/**
 * Site chrome shared by the client-rendered pages (home, privacy) and the
 * server-rendered pages (story, roadmap, journal). Keep it free of browser APIs.
 */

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
          <a href="/demo/" className="s-btn s-btn-ghost-light">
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
