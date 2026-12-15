import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  WAITLIST_CONSENT_TEXT,
  WAITLIST_CONSENT_VERSION,
  WAITLIST_PILOT_TEXT,
  WAITLIST_PRIVACY_SHORT,
  isValidEmail,
  type PublicConfig,
} from "@james/shared";
import { Alert, AlertDescription } from "@james/ui/alert";
import { Button } from "@james/ui/button";
import { Checkbox } from "@james/ui/checkbox";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@james/ui/collapsible";
import { Input } from "@james/ui/input";
import { Label } from "@james/ui/label";
import { Textarea } from "@james/ui/textarea";

const field = "grid gap-1.5";
const fieldLabel = "text-[0.95rem] font-semibold";
const control = "h-[46px] rounded-[10px] bg-card px-3 text-base md:text-base";
const checkRow = "grid grid-cols-[24px_1fr] items-start gap-2 text-[0.95rem]";
const checkBox = "mt-[3px] size-5 rounded-[5px] border-faint bg-card";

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
  const consentRef = useRef<HTMLButtonElement>(null);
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
      <div className="s-success rounded-xl bg-ok-bg p-4 outline-none [&_p]:m-0" ref={successRef} tabIndex={-1} role="status">
        <h3 className="mt-0 text-[#1f5f39]">{confirmationEmail ? "Please check your inbox" : "You're on the waiting list"}</h3>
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
    <form className="grid gap-3.5" onSubmit={submit} noValidate aria-describedby="s-form-privacy">
      <div className={field}>
        <Label htmlFor="s-email" className={fieldLabel}>
          Email address
        </Label>
        <Input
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
          className={control}
        />
      </div>
      <div className={checkRow}>
        <Checkbox
          id="s-consent"
          ref={consentRef}
          checked={consent}
          onCheckedChange={(v) => setConsent(v === true)}
          aria-invalid={err?.field === "consentUpdates" || undefined}
          required
          className={checkBox}
        />
        <Label htmlFor="s-consent" className="block text-[0.95rem] leading-normal font-normal">
          {WAITLIST_CONSENT_TEXT}
        </Label>
      </div>
      <div className={checkRow}>
        <Checkbox id="s-pilot" checked={pilot} onCheckedChange={(v) => setPilot(v === true)} className={checkBox} />
        <Label htmlFor="s-pilot" className="block text-[0.95rem] leading-normal font-normal">
          {WAITLIST_PILOT_TEXT}
        </Label>
      </div>
      <Collapsible className="group/opt">
        <CollapsibleTrigger className="inline-flex cursor-pointer items-center gap-1.5 rounded-md text-[0.95rem] font-semibold text-primary hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true" className="transition-transform group-data-[state=open]/opt:rotate-90">
            <path d="m9 6 6 6-6 6" />
          </svg>
          Tell us about your boat (optional)
        </CollapsibleTrigger>
        <CollapsibleContent className="grid gap-3 pt-3">
          <div className={field}>
            <Label htmlFor="s-name" className={fieldLabel}>
              First name
            </Label>
            <Input id="s-name" autoComplete="given-name" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} className={control} />
          </div>
          <div className={field}>
            <Label htmlFor="s-boat" className={fieldLabel}>
              Boat type
            </Label>
            <Input
              id="s-boat"
              maxLength={80}
              placeholder="e.g. 38 ft sailing yacht"
              value={boatType}
              onChange={(e) => setBoatType(e.target.value)}
              className={control}
            />
          </div>
          <div className={field}>
            <Label htmlFor="s-equipment" className={fieldLabel}>
              Current onboard equipment
            </Label>
            <Textarea
              id="s-equipment"
              maxLength={300}
              rows={3}
              placeholder="e.g. Signal K on a Raspberry Pi, Home Assistant, Victron charger"
              value={equipment}
              onChange={(e) => setEquipment(e.target.value)}
              className="min-h-[92px] rounded-[10px] bg-card px-3 py-2.5 text-base md:text-base"
            />
          </div>
        </CollapsibleContent>
      </Collapsible>
      {/* Honeypot: hidden from people and assistive technology. */}
      <div className="s-hp" aria-hidden="true">
        <label htmlFor="s-website">Website</label>
        <input id="s-website" tabIndex={-1} autoComplete="off" value={website} onChange={(e) => setWebsite(e.target.value)} />
      </div>
      {err && (
        <Alert variant="danger" id="s-form-error" role="alert" className="py-2.5">
          <AlertDescription className="text-[0.95rem] text-destructive">{err.message}</AlertDescription>
        </Alert>
      )}
      <Button type="submit" className="h-11 rounded-xl" disabled={state.kind === "submitting"}>
        {state.kind === "submitting" ? "Joining…" : "Join the waiting list"}
      </Button>
      <p className="s-fine" id="s-form-privacy">
        {WAITLIST_PRIVACY_SHORT} Read the <a href="/privacy/">privacy notice</a>.
      </p>
    </form>
  );
}
