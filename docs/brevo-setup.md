# Brevo setup for the James waiting list

## What existed before (v0.1)

The waiting list saved signups **only** in James's SQLite database. There was no Brevo (or other
e-mail provider) code, no list ID setting and no outgoing e-mail; the form promised "no marketing
platforms". Adding Brevo values to `.env` alone would have done nothing.

## What James does now (v0.2)

```
form ─▶ POST /api/v1/waitlist ─▶ SQLite: waitlist row + outbox row (same transaction)
                                         │
             background worker (≤15 s) ──┘──▶ Brevo API (server side, `api-key` header)
```

- `NEWSLETTER_PROVIDER=local` (default): signups stay local; nothing is queued or sent.
- `NEWSLETTER_PROVIDER=brevo`: each **new** signup gets an outbox row (`newsletter_sync`) in the
  same database transaction, so a Brevo outage or restart never loses a signup. Duplicates create
  nothing new (no second confirmation e-mail), and the response is identical either way.
- Every attempt first **reads** the contact in Brevo, then:

| Brevo state | Double opt-in (default) | Single opt-in (explicit) |
| --- | --- | --- |
| Not found | `POST /contacts/doubleOptinConfirmation` (`includeListIds`, `templateId`, `redirectionUrl`) → `confirmation_pending` | `POST /contacts` (`listIds`, `updateEnabled:false`) → `accepted` |
| Exists, not on James list | same DOI request → `confirmation_pending` | `PUT /contacts/{email}` with `listIds:[James]` only → `accepted` |
| Already on the James list | nothing sent → `already_subscribed` | same |
| Blocklisted, or unsubscribed from the James list | nothing sent → `suppressed` | same |

James never sends `emailBlacklisted`, `unlinkListIds`, `forceMerge`, `updateEnabled:true` or the
`EMAIL` attribute, so other list memberships, subscription preferences, blocklist state and other
products' (e.g. Rumbline's) attributes are untouched. Existing contacts are never treated as proof
of James consent: consent comes only from the James form.

### Sync states (`newsletter-status`)

| State | Meaning |
| --- | --- |
| *(no row)* | Saved locally only (local mode, or signed up before Brevo was enabled) |
| `queued` | Waiting for the first/next attempt (also while Brevo is misconfigured) |
| `sending` | In flight (a restart turns it into `queued` for single, `uncertain` for double opt-in) |
| `confirmation_pending` | Brevo accepted the DOI request and sends the confirmation e-mail. **Not** confirmed. |
| `confirmed` | `newsletter-refresh` saw the contact on the James list (Brevo adds it only after the click) |
| `accepted` | Single opt-in: contact is on the James list |
| `already_subscribed` / `suppressed` | See table above |
| `uncertain` | A DOI request whose outcome is unknown (timeout, 5xx, dropped connection, crash). **Not resent automatically** — a resend could e-mail the person twice. |
| `failed` | Rejected by Brevo (4xx validation) or attempts exhausted. Needs the operator. |

Retries: rate limits (429, honouring `Retry-After`/`X-RateLimit-Reset`), 503s, network errors that
happen before sending, and (single opt-in only) ambiguous errors are retried with exponential backoff
(1 min × 2ⁿ, ±20 % jitter, max 6 h) up to `BREVO_MAX_ATTEMPTS` (default 8). A rejected API key (401/403)
pauses all sending for 30 minutes without using up attempts.

The redirect page is **not** proof of confirmation, and James accepts no confirmation flag from a URL.
Confirmation is only recorded from Brevo's authoritative contact data (`newsletter-refresh`).

## Setting up Brevo (by the operator, in the Brevo web app)

Nothing below is created automatically by James.

1. **List** — *Contacts → Lists → Create a list*, e.g. "James — waiting list" (a separate list
   from any Rumbline list). Open it: the numeric **ID** is shown in the list overview/URL. That is
   `BREVO_LIST_ID` (a whole number, not the name).
2. **Sender** — *Senders, domains & dedicated IPs*: add and verify the sender address you want the
   confirmation e-mail to come from, and authenticate its domain (DKIM/DMARC) for deliverability.
3. **DOI template** — *Templates → New template* (or the *Default template for double opt-in*):
   it must contain the confirmation link `{{ params.DOIurl }}`; set its sender and subject; activate it.
   Its numeric ID is `BREVO_DOI_TEMPLATE_ID`.
4. **Redirect page** — where people land after clicking the link, e.g.
   `https://meetjames.rumbline.eu/our-story` (any existing public page works; there is no special
   "confirmed" page yet). That is `BREVO_DOI_REDIRECT_URL` (https only).
5. **API key** — *Settings → SMTP & API → API keys → Generate a new API key*, named e.g.
   "James website". Store it only in the Portainer stack (`BREVO_API_KEY`). An SMTP key
   (`xsmtpsib-…`) does not work and is rejected by James's configuration check. If your Brevo
   account restricts API access by IP address, allow the server's outgoing IP.
6. **Optional attributes** — only if you want extra details in Brevo. Create the attributes first
   (*Contacts → Settings → Contact attributes*); names must start with `JAMES_` so they can never
   overwrite shared/Rumbline attributes. Then map them, e.g.
   `BREVO_ATTRIBUTE_MAP=firstName=JAMES_FIRSTNAME,pilotInterest=JAMES_PILOT_INTEREST`
   (fields: `firstName`, `pilotInterest` (boolean), `boatType`, `equipment`, `source`,
   `consentVersion`, `signupDate` (YYYY-MM-DD)). Pilot interest stays a separate attribute; it is
   never treated as newsletter consent. Leave the map empty to send only the e-mail address.

## Runtime configuration (Portainer → James stack → Environment variables)

```
NEWSLETTER_PROVIDER=brevo
BREVO_API_KEY=<secret>
BREVO_LIST_ID=<numeric list id>
BREVO_OPT_IN_MODE=double
BREVO_DOI_TEMPLATE_ID=<numeric template id>
BREVO_DOI_REDIRECT_URL=https://meetjames.rumbline.eu/our-story
BREVO_ATTRIBUTE_MAP=
```

These are runtime values for the James backend. They are not needed at image build time and never
reach the browser, the page HTML or `/api/v1/config` (which only exposes whether a confirmation
e-mail is sent). Apply them with **Update the stack** (the container restarts) — no new image needed.

Single opt-in only by explicit choice: `BREVO_OPT_IN_MODE=single` (template and redirect then not
needed). With `double` and a missing template James **does not fall back** to single opt-in; it
reports the problem and keeps signups queued.

Check after the restart:

```bash
docker exec james-demo node dist/cli.mjs newsletter-status
```

It prints the provider, opt-in mode, list ID, any configuration problems, queue counts and the
last 24 h of call outcomes — never the API key or e-mail addresses. `/api/v1/health/ready`
reports `"newsletter": "brevo" | "local" | "misconfigured"`. Misconfiguration never stops the
website, the demo or local signups.

## Existing signups (explicit backfill)

Nothing is backfilled automatically — not on start-up, not when Brevo is enabled.

```bash
docker exec james-demo node dist/cli.mjs newsletter-backfill
```

That is a **dry run**: it shows how many signups are eligible and how many are excluded by consent
version. Eligible = update consent given, consent version that disclosed the e-mail service
(currently `2026-12-02.v2`), and no existing provider record. Apply with:

```bash
docker exec james-demo node dist/cli.mjs newsletter-backfill --apply
```

Each run is recorded in `newsletter_backfill_runs`. Backfilled contacts go through the same checks
(suppressions respected, double opt-in e-mail if configured). Re-running queues nothing twice.

**Signups under consent version `2026-12-01.v1`** were told their address would not go to marketing
platforms, so they are excluded by default. Including them
(`--consent-version 2026-12-01.v1`) is a deliberate privacy/legal decision for the operator, not a
technical step — for example, only after informing those people. Double opt-in at least means nobody
is added to the list without clicking.

## Operations

| Command | Use |
| --- | --- |
| `newsletter-status [--json]` | Configuration and queue health |
| `newsletter-refresh` | Check `confirmation_pending` contacts in Brevo; mark `confirmed` when they are on the list. Run occasionally (e.g. daily). |
| `newsletter-retry` (= `--failed`) | Re-queue `failed` rows after fixing the cause |
| `newsletter-retry --uncertain` | Re-queue `uncertain` rows. **First check in Brevo** (*Contacts* → search the address, or the DOI template's sending logs) whether the confirmation e-mail already went out; retrying may send it again. To find the affected addresses, use `waitlist-export` and the `newsletter_sync` table. |
| `waitlist-delete <email>` | Erasure: deletes the local signup and its sync history. It reminds you if the address reached Brevo — delete or unsubscribe the contact in Brevo as well; James does not delete Brevo contacts. |

The running service picks up re-queued rows within ~15 s (CLI changes go through the shared
database file).

## Backup and rollback

- `newsletter_sync`, `newsletter_attempts` and `newsletter_backfill_runs` are new tables (schema
  version 2, additive; existing signups untouched). Take a backup before upgrading:
  `docker exec james-demo node dist/cli.mjs backup /data/backups/pre-0.2.0.sqlite`.
- Rolling back the image to v0.1.0 after the upgrade requires restoring that backup (v0.1.0 refuses
  a schema-2 database). Signups made after the upgrade would be lost in that case — export them first
  with `waitlist-export`.
- To stop sending without a rollback: set `NEWSLETTER_PROVIDER=local` and update the stack. Queued
  rows stay in the database untouched; switching back resumes them.

## What was tested (no real Brevo calls)

Mock HTTP server (`apps/core/test/brevoMock.ts`) covering: new and existing contacts, independent
list memberships preserved, blocklisted and list-unsubscribed contacts, missing settings, malformed
list/template IDs, invalid opt-in mode, SMTP-key detection, 429 with `Retry-After`, 4xx, 5xx,
timeouts, bounded retries, auth failure pause, duplicate requests, DOI pending vs. confirmed,
restart persistence and in-flight recovery, v1 → v2 migration without auto-backfill, dry-run-first
backfill, erasure cascade, and no e-mail addresses in status/attempt logs. Request shapes were checked
against Brevo's official SDK (`@getbrevo/brevo` 6.2.0); the developer documentation site itself was
not reachable from the build environment.

**Not verified:** a real Brevo account, list, DOI template, sender, deliverability and the actual
confirmation e-mail. Verify with one test address after configuring (status should go
`confirmation_pending` → after clicking and `newsletter-refresh` → `confirmed`).
