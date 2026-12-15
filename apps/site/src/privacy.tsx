import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { WAITLIST_CONSENT_TEXT, WAITLIST_CONSENT_VERSION, WAITLIST_PILOT_TEXT, type PublicConfig } from "@james/shared";
import "./content.css";
import { Footer, SiteHeader } from "./chrome";

/**
 * Privacy notice. The wording is editable; operator name and contact address come
 * from JAMES_OPERATOR_NAME / JAMES_CONTACT_EMAIL and are never invented here.
 * Have this text reviewed before public launch.
 */
function Privacy() {
  const [operator, setOperator] = useState<PublicConfig["operator"] | null>(null);
  const [confirmationEmail, setConfirmationEmail] = useState(false);
  useEffect(() => {
    fetch("/api/v1/config")
      .then((r) => r.json() as Promise<PublicConfig>)
      .then((c) => {
        setOperator(c.operator);
        setConfirmationEmail(c.newsletter?.confirmationEmail ?? false);
      })
      .catch(() => setOperator({ name: null, contactEmail: null }));
  }, []);
  const who = operator?.name ?? "Rumbline (operator details to be published before launch)";
  const contact = operator?.contactEmail;
  return (
    <>
      <SiteHeader current="privacy" />
      <main id="main" className="s-section">
        <article className="s-wrap s-narrow s-prose">
          <h1>Privacy notice</h1>
          <p className="s-fine">Applies to the James website and public demo. Consent wording version {WAITLIST_CONSENT_VERSION}.</p>

          <h2>Who is responsible</h2>
          <p>
            James is a Rumbline product. The website and waiting list are operated by {who}.{" "}
            {contact ? (
              <>
                Contact: <a href={`mailto:${contact}`}>{contact}</a>.
              </>
            ) : (
              "A contact address for privacy questions will be published here before the waiting list is promoted."
            )}
          </p>

          <h2>Waiting list</h2>
          <p>When you join the waiting list we store:</p>
          <ul>
            <li>your email address (in lower case);</li>
            <li>the date and time you signed up, and the version of the consent wording you agreed to;</li>
            <li>whether you ticked the optional pilot box;</li>
            <li>anything you chose to add: first name, boat type and current equipment;</li>
            <li>a short source label (for example a campaign reference in the link you followed, or the referring website's name) — no tracking cookies.</li>
          </ul>
          <p>You agreed to: “{WAITLIST_CONSENT_TEXT}”</p>
          <p>Optional: “{WAITLIST_PILOT_TEXT}”</p>
          <p>
            We use this only to send occasional updates about James and, if you asked, to contact you about the pilot. We don't sell it, don't
            use it for advertising and don't use it to train AI models. Your signup is stored in a database on our own server.
          </p>

          <h2>Email service provider</h2>
          <p>
            Emails about James are sent through <strong>Brevo</strong>, our email service provider. To send them, your email
            address is added to a James list in our Brevo account, together with only those optional details we have configured to pass on (for
            example whether you're interested in the pilot). Brevo processes this on our behalf; see Brevo's own privacy policy for how it
            handles data.
          </p>
          <p>
            {confirmationEmail
              ? "When you sign up, Brevo sends you an email asking you to confirm your address. You are added to the James list only after you confirm. If you don't confirm, you won't receive updates."
              : "At the moment we don't send an automatic confirmation email. If we start asking new subscribers to confirm their address, this notice will say so."}{" "}
            Every email contains a link to unsubscribe. Unsubscribing in Brevo, or being on Brevo's block list, is always respected: James never
            subscribes you again automatically.
          </p>
          <p>
            You can ask us at any time to remove your details or to stop sending updates
            {contact ? (
              <>
                {" "}
                by writing to <a href={`mailto:${contact}`}>{contact}</a>
              </>
            ) : null}
            . We then delete your signup from our server and remove you from the James list in Brevo. We keep waiting list details until James
            launches or until you ask us to delete them, whichever comes first.
          </p>
          <p className="s-fine">
            People who joined before {WAITLIST_CONSENT_VERSION.slice(0, 10)} signed up under an earlier notice that said addresses would stay on
            our own server. Their addresses are not passed to Brevo without a separate decision and, where required, their permission.
          </p>

          <h2>Public demo</h2>
          <p>
            The demo uses simulated data for a fictional boat. To keep your demo separate from other visitors', your browser receives a
            technical session cookie (<code>james_demo</code>). It contains only a random identifier, expires after inactivity, and is not
            used for tracking. Your demo session — including any questions you ask — is held in memory and discarded when it expires.
          </p>

          <h2>AI assistant</h2>
          <p>
            If the AI assistant is enabled, your question and the current simulated readings, events and reference notes for your demo session
            are sent to a cloud AI provider to generate an answer. Waiting list details are never sent. Please don't enter personal information
            in questions.
          </p>

          <h2>Logs and security</h2>
          <p>
            The server keeps limited technical logs (errors and service events, without your waiting list details) for a short time, and
            uses short-lived in-memory counters keyed by IP address to limit abuse. We don't use analytics, advertising cookies or third-party
            fonts.
          </p>

          <h2>Your rights</h2>
          <p>
            Depending on where you live, you may have the right to access, correct or delete your data, to object to its use and to complain to
            a data protection authority.
          </p>
        </article>
      </main>
      <Footer />
    </>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Privacy />
  </StrictMode>,
);
