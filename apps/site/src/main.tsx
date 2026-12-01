import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import type { StateSnapshot } from "@james/shared";
import { ProductPreview } from "@james/dashboard/preview";
import "@james/dashboard/styles.css";
import "./site.css";
import { availableNow, benefits, faq, hero, inTesting, localFirst, planned, status } from "./content";
import { Waitlist } from "./Waitlist";
import { Footer, Logo } from "./chrome";

function BenefitIcon({ name }: { name: "bolt" | "alert" | "chat" }) {
  const d = {
    bolt: <path d="M13 2.5L5 13.5h6l-1 8 8-11h-6z" />,
    alert: (
      <>
        <path d="M12 3.5l9.5 16.5h-19z" />
        <path d="M12 10v4.5M12 17.4v.1" />
      </>
    ),
    chat: <path d="M4 5h16v11H9l-5 4z" />,
  }[name];
  return (
    <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {d}
    </svg>
  );
}

function Preview() {
  const [snap, setSnap] = useState<StateSnapshot | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    fetch("/api/v1/demo/preview")
      .then((r) => (r.ok ? (r.json() as Promise<StateSnapshot>) : Promise.reject(new Error(String(r.status)))))
      .then(setSnap)
      .catch(() => setFailed(true));
  }, []);
  return (
    <figure className="s-preview">
      <div className="s-preview-bar" aria-hidden="true">
        <span />
        <span />
        <span />
        <em>James · Overview</em>
      </div>
      <div className="s-preview-body">
        {snap ? (
          <div inert>
            <ProductPreview snapshot={snap} />
          </div>
        ) : failed ? (
          <p className="s-preview-empty">The live preview couldn't load. You can still open the demo.</p>
        ) : (
          <p className="s-preview-empty" role="status">
            Loading preview…
          </p>
        )}
      </div>
      <figcaption>The real James interface, showing simulated data for the fictional demo boat Saltwind.</figcaption>
    </figure>
  );
}

function Landing() {
  return (
    <>
      <a href="#main" className="s-skip">
        Skip to content
      </a>
      <header className="s-nav">
        <Logo />
        <nav aria-label="Main">
          <a href="#how">How it works</a>
          <a href="#faq">FAQ</a>
          <a href="/demo/" className="s-btn s-btn-ghost-light">
            Explore the demo
          </a>
        </nav>
      </header>
      <main id="main">
        <section className="s-hero">
          <div className="s-wrap s-hero-grid">
            <div>
              <p className="s-eyebrow">{hero.eyebrow}</p>
              <h1>{hero.title}</h1>
              <p className="s-lead">{hero.lead}</p>
              <p className="s-audience">{hero.audience}</p>
              <div className="s-ctas">
                <a className="s-btn s-btn-primary s-btn-lg" href="/demo/">
                  Explore the demo
                </a>
                <a className="s-btn s-btn-secondary s-btn-lg" href="#waitlist">
                  Join the waiting list
                </a>
              </div>
              <p className="s-note">{hero.note}</p>
            </div>
            <Preview />
          </div>
        </section>

        <section className="s-section" aria-labelledby="benefits-title">
          <div className="s-wrap">
            <h2 id="benefits-title">What James does for you</h2>
            <div className="s-cards">
              {benefits.map((b) => (
                <article key={b.title} className="s-card">
                  <div className="s-card-icon">
                    <BenefitIcon name={b.icon} />
                  </div>
                  <h3>{b.title}</h3>
                  <p>{b.body}</p>
                </article>
              ))}
            </div>
          </div>
        </section>

        <section className="s-section s-section-alt" id="how" aria-labelledby="local-title">
          <div className="s-wrap s-two">
            <div>
              <h2 id="local-title">{localFirst.title}</h2>
              <p>{localFirst.body}</p>
            </div>
            <div className="s-split">
              <div className="s-card">
                <h3>Works without internet</h3>
                <ul className="s-list s-list-ok">
                  {localFirst.offline.map((x) => (
                    <li key={x}>{x}</li>
                  ))}
                </ul>
              </div>
              <div className="s-card">
                <h3>Needs an internet connection</h3>
                <ul className="s-list">
                  {localFirst.online.map((x) => (
                    <li key={x}>{x}</li>
                  ))}
                </ul>
              </div>
            </div>
          </div>
        </section>

        <section className="s-section" aria-labelledby="features-title">
          <div className="s-wrap">
            <h2 id="features-title">What you can see today — and what's planned</h2>
            <div className="s-three">
              <div className="s-card">
                <h3>
                  <span className="s-tag s-tag-now">In the demo today</span>
                </h3>
                <ul className="s-list s-list-ok">
                  {availableNow.map((x) => (
                    <li key={x}>{x}</li>
                  ))}
                </ul>
              </div>
              <div className="s-card">
                <h3>
                  <span className="s-tag s-tag-test">Built, being tested on board</span>
                </h3>
                <ul className="s-list">
                  {inTesting.map((x) => (
                    <li key={x}>{x}</li>
                  ))}
                </ul>
              </div>
              <div className="s-card">
                <h3>
                  <span className="s-tag s-tag-planned">Planned — not available yet</span>
                </h3>
                <ul className="s-list">
                  {planned.map((x) => (
                    <li key={x}>{x}</li>
                  ))}
                </ul>
              </div>
            </div>
          </div>
        </section>

        <section className="s-section s-section-alt" aria-labelledby="status-title">
          <div className="s-wrap s-narrow">
            <h2 id="status-title">{status.title}</h2>
            <p>{status.body}</p>
          </div>
        </section>

        <section className="s-section" id="waitlist" aria-labelledby="waitlist-title">
          <div className="s-wrap s-two">
            <div>
              <h2 id="waitlist-title">Join the waiting list</h2>
              <p>Hear when James is ready to try on your own boat. Only your email address is required.</p>
              <p className="s-fine">
                Joining the waiting list is separate from the pilot. Tick the pilot box only if you'd like us to consider your boat for early
                testing.
              </p>
            </div>
            <div className="s-card">
              <Waitlist />
            </div>
          </div>
        </section>

        <section className="s-section s-section-alt" id="faq" aria-labelledby="faq-title">
          <div className="s-wrap s-narrow">
            <h2 id="faq-title">Questions</h2>
            {faq.map((f) => (
              <details key={f.q} className="s-faq">
                <summary>{f.q}</summary>
                <p>{f.a}</p>
              </details>
            ))}
          </div>
        </section>
      </main>
      <Footer />
    </>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Landing />
  </StrictMode>,
);
