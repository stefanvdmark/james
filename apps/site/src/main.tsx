import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import type { LatestArticlesResponse, PublicRoadmap, StateSnapshot } from "@james/shared";
import { ProductPreview } from "@james/dashboard/preview";
import "./app.css";
import { faq, hero, localFirst, pillars, status, storyTeaser, type PillarIcon } from "./content";
import { Waitlist } from "./Waitlist";
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@james/ui/accordion";
import { Footer, SiteCard, SiteHeader, cta, formatDate } from "./chrome";
import { ArticleGrid, RoadmapPreview, StatusTag } from "./pages/content";

function PillarIconSvg({ name }: { name: PillarIcon }) {
  const d = {
    compass: (
      <>
        <circle cx="12" cy="12" r="9" />
        <path d="M15.5 8.5l-2 5-5 2 2-5z" />
      </>
    ),
    anchor: (
      <>
        <circle cx="12" cy="5" r="2" />
        <path d="M12 7v13M8 11h8M5 14c0 3.5 3 6 7 6s7-2.5 7-6" />
      </>
    ),
    bolt: <path d="M13 2.5L5 13.5h6l-1 8 8-11h-6z" />,
    signal: <path d="M4 18h.01M8 18v-4M12 18v-8M16 18V7M20 18V4" />,
    chat: <path d="M4 5h16v11H9l-5 4z" />,
  }[name];
  return (
    <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {d}
    </svg>
  );
}

function useJson<T>(url: string): { data: T | null; failed: boolean } {
  const [data, setData] = useState<T | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let alive = true;
    fetch(url)
      .then((r) => (r.ok ? (r.json() as Promise<T>) : Promise.reject(new Error(String(r.status)))))
      .then((d) => alive && setData(d))
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
    };
  }, [url]);
  return { data, failed };
}

function Preview() {
  const { data: snap, failed } = useJson<StateSnapshot>("/api/v1/demo/preview");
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

function RoadmapTeaser() {
  const { data, failed } = useJson<PublicRoadmap>("/api/v1/content/roadmap");
  return (
    <SiteCard className="s-teaser">
      <p className="s-kicker s-kicker-light">Roadmap</p>
      <h2 id="roadmap-title">What's ready, and what comes next</h2>
      {data ? (
        <>
          <RoadmapPreview roadmap={data} limit={6} />
          <p className="s-fine">
            Last reviewed {formatDate(data.lastReviewed)}. The order may change with testing and owner feedback.
          </p>
        </>
      ) : failed ? (
        <p>The roadmap preview couldn't load.</p>
      ) : (
        <p role="status">Loading…</p>
      )}
      <p>
        <a className="s-link-arrow" href="/roadmap">
          See the full roadmap
        </a>
      </p>
    </SiteCard>
  );
}

function LatestJournal() {
  const { data, failed } = useJson<LatestArticlesResponse>("/api/v1/content/articles?limit=3");
  const articles = data?.articles ?? [];
  return (
    <section className="s-section" aria-labelledby="journal-title">
      <div className="s-wrap">
        <div className="s-section-head">
          <h2 id="journal-title">From the journal</h2>
          <a className="s-link-arrow" href="/blog">
            All articles
          </a>
        </div>
        {articles.length > 0 ? (
          <ArticleGrid articles={articles} />
        ) : data || failed ? (
          <p className="s-muted">
            {data?.status === "unavailable" || failed
              ? "The journal couldn't be loaded right now."
              : "The first articles — about working without internet, anchor watch and managing energy on board — are being written."}{" "}
            <a href="/blog">Visit the journal</a>.
          </p>
        ) : (
          <p className="s-muted" role="status">
            Loading…
          </p>
        )}
      </div>
    </section>
  );
}

function Landing() {
  return (
    <>
      <SiteHeader current="home" />
      <main id="main">
        <section className="s-hero">
          <div className="s-wrap s-hero-grid">
            <div>
              <p className="s-eyebrow">{hero.eyebrow}</p>
              <h1>{hero.title}</h1>
              <p className="s-lead">{hero.lead}</p>
              <p className="s-audience">{hero.audience}</p>
              <div className="s-ctas">
                <a className={cta("primary", "lg")} href="/demo/">
                  Explore the demo
                </a>
                <a className={cta("on-dark", "lg")} href="#waitlist">
                  Join the waiting list
                </a>
              </div>
              <p className="s-note">{hero.note}</p>
            </div>
            <Preview />
          </div>
        </section>

        <section className="s-section" id="how" aria-labelledby="pillars-title">
          <div className="s-wrap">
            <div className="s-narrow s-intro">
              <h2 id="pillars-title">One onboard experience</h2>
              <p>
                James brings together what you normally check in separate places. Each part is labelled with what you can see today and what is
                still to come.
              </p>
            </div>
            <ol className="s-pillars">
              {pillars.map((p) => (
                <li key={p.id} className="s-pillar" id={`pillar-${p.id}`}>
                  <div className="s-card-icon size-11 rounded-xl bg-teal-soft text-primary">
                    <PillarIconSvg name={p.icon} />
                  </div>
                  <div className="s-pillar-text">
                    <h3>{p.title}</h3>
                    <p>{p.body}</p>
                    <ul className="s-availability" aria-label={`Availability: ${p.title}`}>
                      {p.availability.map((a) => (
                        <li key={a.label}>
                          <StatusTag status={a.status} />
                          <span>{a.label}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                </li>
              ))}
            </ol>
          </div>
        </section>

        <section className="s-section s-section-alt" aria-labelledby="local-title">
          <div className="s-wrap s-two">
            <div>
              <h2 id="local-title">{localFirst.title}</h2>
              <p>{localFirst.body}</p>
            </div>
            <div className="s-split">
              <SiteCard>
                <h3>Works without internet</h3>
                <ul className="s-list s-list-ok">
                  {localFirst.offline.map((x) => (
                    <li key={x}>{x}</li>
                  ))}
                </ul>
              </SiteCard>
              <SiteCard>
                <h3>Needs an internet connection</h3>
                <ul className="s-list">
                  {localFirst.online.map((x) => (
                    <li key={x}>{x}</li>
                  ))}
                </ul>
              </SiteCard>
            </div>
          </div>
        </section>

        <section className="s-section" aria-labelledby="story-title">
          <div className="s-wrap s-teasers">
            <SiteCard className="s-teaser s-teaser-story">
              <p className="s-kicker s-kicker-light">Our story</p>
              <h2 id="story-title">{storyTeaser.title}</h2>
              <blockquote>
                <p>“{storyTeaser.quote}”</p>
              </blockquote>
              <p className="s-fine">— {storyTeaser.author}</p>
              <p>
                <a className="s-link-arrow" href="/our-story">
                  Read the story
                </a>
              </p>
            </SiteCard>
            <section aria-labelledby="roadmap-title" className="s-teaser-wrap">
              <RoadmapTeaser />
            </section>
          </div>
        </section>

        <LatestJournal />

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
            <SiteCard className="p-6">
              <Waitlist />
            </SiteCard>
          </div>
        </section>

        <section className="s-section s-section-alt" id="faq" aria-labelledby="faq-title">
          <div className="s-wrap s-narrow">
            <h2 id="faq-title">Questions</h2>
            <Accordion type="multiple" className="overflow-hidden rounded-xl border bg-card shadow-xs">
              {faq.map((f) => (
                <AccordionItem key={f.q} value={f.q} className="px-4">
                  <AccordionTrigger className="py-3.5 text-base font-semibold hover:no-underline [&[data-state=open]]:text-primary">{f.q}</AccordionTrigger>
                  <AccordionContent className="text-[0.95rem] text-muted-foreground">
                    <p className="m-0">{f.a}</p>
                  </AccordionContent>
                </AccordionItem>
              ))}
            </Accordion>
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
