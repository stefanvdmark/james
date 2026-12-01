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

export function Footer() {
  return (
    <footer className="s-footer">
      <div className="s-wrap s-footer-grid">
        <div>
          <strong>James</strong> — A Rumbline product
          <br />
          <span>In early development. Version 0.1 is a read-only preview.</span>
        </div>
        <nav aria-label="Footer">
          <a href="/demo/">Demo</a>
          <a href="/#waitlist">Waiting list</a>
          <a href="/privacy/">Privacy</a>
        </nav>
      </div>
    </footer>
  );
}
