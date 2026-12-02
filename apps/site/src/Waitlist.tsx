import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  WAITLIST_CONSENT_TEXT,
  WAITLIST_CONSENT_VERSION,
  WAITLIST_PILOT_TEXT,
  WAITLIST_PRIVACY_SHORT,
  isValidEmail,
  type PublicConfig,
} from "@james/shared";

type State = { kind: "idle" } | { kind: "submitting" } | { kind: "success" } | { kind: "error"; message: string; field: string | null };

function refParam(): string {
  try {
    return (new URLSearchParams(location.search).get("ref") ?? "").slice(0, 100);
  } catch {
    return "";
  }
}

export function Waitlist() {
  const [state, setState] = useState<State>({ kind: "idle" });
  const [email, setEmail] = useState("");
  const [consent, setConsent] = useState(false);
  const [pilot, setPilot] = useState(false);
  const [name, setName] = useState("");
  const [boatType, setBoatType] = useState("");
  const [equipment, setEquipment] = useState("");
  const [website, setWebsite] = useState(""); // honeypot
  const emailRef = useRef<HTMLInputElement>(null);
  const consentRef = useRef<HTMLInputElement>(null);
  const successRef = useRef<HTMLDivElement>(null);
  // Whether new signups receive a confirmation e-mail (server setting), for truthful copy.
  const [confirmationEmail, setConfirmationEmail] = useState<boolean | null>(null);
  useEffect(() => {
    fetch("/api/v1/config")
      .then((r) => r.json() as Promise<PublicConfig>)
      .then((c) => setConfirmationEmail(c.newsletter?.confirmationEmail ?? false))
      .catch(() => setConfirmationEmail(null));
  }, []);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!isValidEmail(email)) {
      setState({ kind: "error", message: "Please enter a valid email address.", field: "email" });
      emailRef.current?.focus();
      return;
    }
    if (!consent) {
      setState({ kind: "error", message: "Please tick the box to confirm that we may email you updates about James.", field: "consentUpdates" });
      consentRef.current?.focus();
      return;
    }
    setState({ kind: "submitting" });
    try {
      const res = await fetch("/api/v1/waitlist", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email,
          consentUpdates: true,
          consentVersion: WAITLIST_CONSENT_VERSION,
          pilotInterest: pilot,
          name,
          boatType,
          equipment,
          source: refParam(),
          website,
        }),
      });
      const data = (await res.json().catch(() => null)) as { ok?: boolean; message?: string; field?: string | null } | null;
      // Success is only shown after the server confirms the database write.
      if (res.ok && data?.ok === true) {
        setState({ kind: "success" });
        setTimeout(() => successRef.current?.focus(), 0);
        return;
      }
      setState({
        kind: "error",
        message: data?.message ?? (res.status === 429 ? "Too many attempts. Please try again later." : "Something went wrong. Please try again."),
        field: data?.field ?? null,
      });
    } catch {
      setState({ kind: "error", message: "We couldn't reach the server. Check your connection and try again.", field: null });
    }
  };

  if (state.kind === "success") {
    return (
      <div className="s-success" ref={successRef} tabIndex={-1} role="status">
        <h3>{confirmationEmail ? "Please check your inbox" : "You're on the waiting list"}</h3>
        {confirmationEmail ? (
          <p>
            Thank you — your signup is saved. If this address is new to our list, you'll receive an email from our email service asking you to
            confirm it. Updates start only after you confirm{pilot ? "; we may contact you about the pilot" : ""}.
          </p>
        ) : confirmationEmail === false ? (
          <p>
            Thank you. Your email address has been saved. We don't send an automatic confirmation email — we'll write when there's real news
            about James{pilot ? ", and we may contact you about the pilot" : ""}.
          </p>
        ) : (
          <p>Thank you. Your signup has been saved{pilot ? ", and we may contact you about the pilot" : ""}.</p>
        )}
      </div>
    );
  }

  const err = state.kind === "error" ? state : null;
  return (
    <form className="s-form" onSubmit={submit} noValidate aria-describedby="s-form-privacy">
      <div className="s-field">
        <label htmlFor="s-email">Email address</label>
        <input
          id="s-email"
          ref={emailRef}
          type="email"
          name="email"
          autoComplete="email"
          inputMode="email"
          required
          maxLength={254}
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          aria-invalid={err?.field === "email" || undefined}
          aria-describedby={err?.field === "email" ? "s-form-error" : undefined}
        />
      </div>
      <div className="s-check">
        <input
          id="s-consent"
          ref={consentRef}
          type="checkbox"
          checked={consent}
          onChange={(e) => setConsent(e.target.checked)}
          aria-invalid={err?.field === "consentUpdates" || undefined}
          required
        />
        <label htmlFor="s-consent">{WAITLIST_CONSENT_TEXT}</label>
      </div>
      <div className="s-check">
        <input id="s-pilot" type="checkbox" checked={pilot} onChange={(e) => setPilot(e.target.checked)} />
        <label htmlFor="s-pilot">{WAITLIST_PILOT_TEXT}</label>
      </div>
      <details className="s-optional">
        <summary>Tell us about your boat (optional)</summary>
        <div className="s-field">
          <label htmlFor="s-name">First name</label>
          <input id="s-name" autoComplete="given-name" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="s-field">
          <label htmlFor="s-boat">Boat type</label>
          <input id="s-boat" maxLength={80} placeholder="e.g. 38 ft sailing yacht" value={boatType} onChange={(e) => setBoatType(e.target.value)} />
        </div>
        <div className="s-field">
          <label htmlFor="s-equipment">Current onboard equipment</label>
          <textarea
            id="s-equipment"
            maxLength={300}
            rows={3}
            placeholder="e.g. Signal K on a Raspberry Pi, Home Assistant, Victron charger"
            value={equipment}
            onChange={(e) => setEquipment(e.target.value)}
          />
        </div>
      </details>
      {/* Honeypot: hidden from people and assistive technology. */}
      <div className="s-hp" aria-hidden="true">
        <label htmlFor="s-website">Website</label>
        <input id="s-website" tabIndex={-1} autoComplete="off" value={website} onChange={(e) => setWebsite(e.target.value)} />
      </div>
      {err && (
        <p className="s-error" id="s-form-error" role="alert">
          {err.message}
        </p>
      )}
      <button type="submit" className="s-btn s-btn-primary" disabled={state.kind === "submitting"}>
        {state.kind === "submitting" ? "Joining…" : "Join the waiting list"}
      </button>
      <p className="s-fine" id="s-form-privacy">
        {WAITLIST_PRIVACY_SHORT} Read the <a href="/privacy/">privacy notice</a>.
      </p>
    </form>
  );
}
