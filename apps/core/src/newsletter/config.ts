/**
 * Newsletter (waiting-list e-mail) provider configuration.
 *
 * Problems are collected, never thrown: a broken Brevo setup must not stop the website,
 * the demo or local signups. It is reported in the start-up log, the readiness endpoint
 * and `newsletter-status`. Secrets are never included in problem messages.
 *
 * Never silently downgraded: with BREVO_OPT_IN_MODE=double (the default) and a missing
 * template, James does not fall back to single opt-in — it reports the problem and
 * keeps signups queued locally until the configuration is fixed.
 */

export type OptInMode = "double" | "single";

/** Local signup fields that may be copied to Brevo contact attributes (opt-in, via BREVO_ATTRIBUTE_MAP). */
export const MAPPABLE_FIELDS = ["firstName", "pilotInterest", "boatType", "equipment", "source", "consentVersion", "signupDate"] as const;
export type MappableField = (typeof MAPPABLE_FIELDS)[number];

/** Attribute names must be James-specific so a shared Brevo account's (e.g. Rumbline's) attributes are never overwritten. */
export const ATTRIBUTE_NAME = /^JAMES_[A-Z0-9_]{1,40}$/;

export interface BrevoSettings {
  apiKey: string;
  listId: number;
  mode: OptInMode;
  doiTemplateId: number | null;
  doiRedirectUrl: string | null;
  attributeMap: Partial<Record<MappableField, string>>;
  baseUrl: string;
  timeoutMs: number;
  maxAttempts: number;
}

export interface NewsletterConfig {
  /** What the operator asked for. "invalid" = unrecognised NEWSLETTER_PROVIDER value. */
  provider: "local" | "brevo" | "invalid";
  /** Opt-in mode that applies when provider = brevo (null otherwise). */
  mode: OptInMode | null;
  /** Parsed list ID when valid (also when other settings are still missing). Not secret. */
  listId: number | null;
  /** Usable settings; null unless provider = brevo and there are no problems. */
  brevo: BrevoSettings | null;
  problems: string[];
}

type Env = Record<string, unknown> & {
  NEWSLETTER_PROVIDER?: string | null;
  BREVO_API_KEY?: string | null;
  BREVO_LIST_ID?: string | null;
  BREVO_OPT_IN_MODE?: string | null;
  BREVO_DOI_TEMPLATE_ID?: string | null;
  BREVO_DOI_REDIRECT_URL?: string | null;
  BREVO_ATTRIBUTE_MAP?: string | null;
  BREVO_API_BASE_URL?: string | null;
  BREVO_TIMEOUT_MS?: number;
  BREVO_MAX_ATTEMPTS?: number;
};

const POSITIVE_INT = /^[1-9]\d{0,9}$/;

function isLocalHost(host: string): boolean {
  return host === "localhost" || host === "127.0.0.1" || host === "[::1]";
}

/** https everywhere; plain http only for a local test server. */
function secureUrl(v: string): URL | null {
  try {
    const u = new URL(v);
    if (u.protocol === "https:") return u;
    if (u.protocol === "http:" && isLocalHost(u.hostname)) return u;
    return null;
  } catch {
    return null;
  }
}

export function parseNewsletterConfig(e: Env): NewsletterConfig {
  const raw = (e.NEWSLETTER_PROVIDER ?? "local").toString().trim().toLowerCase() || "local";
  if (raw === "local") return { provider: "local", mode: null, listId: null, brevo: null, problems: [] };
  if (raw !== "brevo") {
    return {
      provider: "invalid",
      mode: null,
      listId: null,
      brevo: null,
      problems: ['NEWSLETTER_PROVIDER must be "local" or "brevo". Signups are saved locally and are not queued for any provider.'],
    };
  }

  const problems: string[] = [];
  const apiKey = e.BREVO_API_KEY ?? null;
  if (!apiKey) problems.push("BREVO_API_KEY is required when NEWSLETTER_PROVIDER=brevo.");
  else if (apiKey.startsWith("xsmtpsib-")) problems.push("BREVO_API_KEY looks like an SMTP key; create an API key (Settings → SMTP & API → API keys).");

  let listId: number | null = null;
  if (!e.BREVO_LIST_ID) problems.push("BREVO_LIST_ID is required (the numeric ID of the James list in Brevo).");
  else if (!POSITIVE_INT.test(e.BREVO_LIST_ID)) problems.push("BREVO_LIST_ID must be a positive whole number (the list's numeric ID, not its name).");
  else listId = Number(e.BREVO_LIST_ID);

  const modeRaw = (e.BREVO_OPT_IN_MODE ?? "double").toLowerCase();
  let mode: OptInMode = "double";
  if (modeRaw === "double" || modeRaw === "single") mode = modeRaw;
  else problems.push('BREVO_OPT_IN_MODE must be "double" or "single". Nothing is sent until this is fixed.');

  let doiTemplateId: number | null = null;
  let doiRedirectUrl: string | null = null;
  if (mode === "double") {
    if (!e.BREVO_DOI_TEMPLATE_ID) problems.push("BREVO_DOI_TEMPLATE_ID is required for double opt-in. James will not fall back to single opt-in.");
    else if (!POSITIVE_INT.test(e.BREVO_DOI_TEMPLATE_ID)) problems.push("BREVO_DOI_TEMPLATE_ID must be a positive whole number.");
    else doiTemplateId = Number(e.BREVO_DOI_TEMPLATE_ID);
    if (!e.BREVO_DOI_REDIRECT_URL) problems.push("BREVO_DOI_REDIRECT_URL is required for double opt-in (page shown after confirming).");
    else if (!secureUrl(e.BREVO_DOI_REDIRECT_URL)) problems.push("BREVO_DOI_REDIRECT_URL must be an https URL.");
    else doiRedirectUrl = e.BREVO_DOI_REDIRECT_URL;
  }

  const attributeMap: Partial<Record<MappableField, string>> = {};
  for (const pair of (e.BREVO_ATTRIBUTE_MAP ?? "").split(",").map((s) => s.trim()).filter(Boolean)) {
    const [field, attr] = pair.split("=").map((s) => s.trim());
    if (!field || !attr || !(MAPPABLE_FIELDS as readonly string[]).includes(field)) {
      problems.push(`BREVO_ATTRIBUTE_MAP: unknown field in "${pair.split("=")[0]}". Allowed: ${MAPPABLE_FIELDS.join(", ")}.`);
    } else if (!ATTRIBUTE_NAME.test(attr)) {
      problems.push(`BREVO_ATTRIBUTE_MAP: attribute for ${field} must start with JAMES_ (upper case), so shared contact attributes are never overwritten.`);
    } else {
      attributeMap[field as MappableField] = attr;
    }
  }

  const baseRaw = e.BREVO_API_BASE_URL ?? "https://api.brevo.com/v3";
  const base = secureUrl(baseRaw);
  if (!base) problems.push("BREVO_API_BASE_URL must be an https URL.");

  return {
    provider: "brevo",
    mode,
    listId,
    problems,
    brevo:
      problems.length === 0 && apiKey && listId !== null && base
        ? {
            apiKey,
            listId,
            mode,
            doiTemplateId,
            doiRedirectUrl,
            attributeMap,
            baseUrl: base.toString().replace(/\/+$/, ""),
            timeoutMs: e.BREVO_TIMEOUT_MS ?? 10_000,
            maxAttempts: e.BREVO_MAX_ATTEMPTS ?? 8,
          }
        : null,
  };
}
