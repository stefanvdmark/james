import type { BrevoSettings } from "./config.js";

/**
 * Minimal Brevo API v3 client (server side only; `api-key` header).
 *
 * Endpoints (checked against Brevo's official SDK @getbrevo/brevo 6.2.0):
 *   GET  /contacts/{email}?identifierType=email_id      → emailBlacklisted, listIds, listUnsubscribed
 *   POST /contacts                                      → { email, listIds, attributes, updateEnabled:false }
 *   PUT  /contacts/{email}?identifierType=email_id      → { listIds, attributes }   (adds; never unlinks)
 *   POST /contacts/doubleOptinConfirmation              → { email, includeListIds, templateId, redirectionUrl, attributes }
 *
 * Deliberately never sent: emailBlacklisted, unlinkListIds, forceMerge, EMAIL attribute
 * (changing a blocklisted contact's e-mail lifts the blocklist), updateEnabled:true.
 */

export type BrevoErrorKind = "auth" | "rate_limited" | "client" | "server" | "timeout" | "network";

export class BrevoError extends Error {
  constructor(
    readonly kind: BrevoErrorKind,
    /** True when the request may have been processed (timeouts, some 5xx, dropped connections). */
    readonly ambiguous: boolean,
    readonly status: number | null,
    readonly code: string | null,
    readonly retryAfterMs: number | null = null,
  ) {
    super(`Brevo ${kind}${status ? ` (HTTP ${status})` : ""}${code ? `: ${code}` : ""}`);
  }
}

export type ContactLookup =
  | { exists: false }
  | { exists: true; blacklisted: boolean; listIds: number[]; unsubscribedListIds: number[] };

export type Attributes = Record<string, string | number | boolean>;

/** Connection errors that happen before a request reaches Brevo: safe to retry. */
const NOT_SENT_CODES = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "EHOSTUNREACH", "ENETUNREACH", "CERT_HAS_EXPIRED", "UNABLE_TO_VERIFY_LEAF_SIGNATURE", "DEPTH_ZERO_SELF_SIGNED_CERT"]);

function retryAfter(res: Response, now: number): number | null {
  const ra = res.headers.get("retry-after");
  if (ra) {
    const sec = Number(ra);
    if (Number.isFinite(sec) && sec >= 0) return sec * 1000;
    const at = Date.parse(ra);
    if (Number.isFinite(at)) return Math.max(0, at - now);
  }
  const reset = res.headers.get("x-ratelimit-reset") ?? res.headers.get("x-sib-ratelimit-reset");
  if (reset) {
    const n = Number(reset);
    if (Number.isFinite(n)) return n > 1e9 ? Math.max(0, n * 1000 - now) : n * 1000; // epoch seconds or seconds-from-now
  }
  return null;
}

export class BrevoClient {
  private readonly fetchFn: typeof fetch;

  constructor(
    private readonly s: BrevoSettings,
    fetchFn?: typeof fetch,
    private readonly clock: () => number = Date.now,
  ) {
    this.fetchFn = fetchFn ?? fetch;
  }

  private async call(method: "GET" | "POST" | "PUT", path: string, body?: unknown): Promise<{ status: number; json: unknown }> {
    let res: Response;
    try {
      res = await this.fetchFn(`${this.s.baseUrl}${path}`, {
        method,
        headers: { "api-key": this.s.apiKey, accept: "application/json", ...(body ? { "content-type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(this.s.timeoutMs),
        redirect: "error",
      });
    } catch (err) {
      const e = err as Error & { cause?: { code?: string } };
      if (e.name === "TimeoutError" || e.name === "AbortError") throw new BrevoError("timeout", true, null, null);
      const code = e.cause?.code ?? null;
      throw new BrevoError("network", !(code && NOT_SENT_CODES.has(code)), null, code);
    }
    const text = await res.text().catch(() => "");
    let json: unknown;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    if (res.ok) return { status: res.status, json };
    const code = json && typeof json === "object" && typeof (json as { code?: unknown }).code === "string" ? (json as { code: string }).code.slice(0, 60) : null;
    if (res.status === 401 || res.status === 403) throw new BrevoError("auth", false, res.status, code);
    if (res.status === 429 || res.status === 425) throw new BrevoError("rate_limited", false, res.status, code, retryAfter(res, this.clock()));
    if (res.status >= 500) throw new BrevoError("server", res.status !== 503, res.status, code);
    throw new BrevoError("client", false, res.status, code);
  }

  private static contactPath(email: string): string {
    return `/contacts/${encodeURIComponent(email)}?identifierType=email_id`;
  }

  async lookup(email: string): Promise<ContactLookup> {
    try {
      const { json } = await this.call("GET", BrevoClient.contactPath(email));
      const c = (json ?? {}) as { emailBlacklisted?: unknown; listIds?: unknown; listUnsubscribed?: unknown };
      const ids = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is number => typeof x === "number") : []);
      return { exists: true, blacklisted: c.emailBlacklisted === true, listIds: ids(c.listIds), unsubscribedListIds: ids(c.listUnsubscribed) };
    } catch (err) {
      if (err instanceof BrevoError && err.kind === "client" && err.status === 404) return { exists: false };
      throw err;
    }
  }

  async createContact(email: string, listId: number, attributes: Attributes): Promise<void> {
    await this.call("POST", "/contacts", { email, listIds: [listId], updateEnabled: false, ...(Object.keys(attributes).length ? { attributes } : {}) });
  }

  /** Adds the existing contact to the list. Other memberships, attributes and blocklist state are untouched. */
  async addToList(email: string, listId: number, attributes: Attributes): Promise<void> {
    await this.call("PUT", BrevoClient.contactPath(email), { listIds: [listId], ...(Object.keys(attributes).length ? { attributes } : {}) });
  }

  /** Brevo sends the confirmation e-mail; the contact joins the list only after confirming. */
  async requestDoubleOptIn(email: string, listId: number, attributes: Attributes): Promise<void> {
    await this.call("POST", "/contacts/doubleOptinConfirmation", {
      email,
      includeListIds: [listId],
      templateId: this.s.doiTemplateId,
      redirectionUrl: this.s.doiRedirectUrl,
      ...(Object.keys(attributes).length ? { attributes } : {}),
    });
  }
}
