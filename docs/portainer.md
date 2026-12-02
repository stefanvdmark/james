# Deploying with Portainer

Portainer can deploy a stack from a Compose file stored in Git. Two separate things must happen:

1. **The image must exist.** Portainer does not build this repository. Publish an image first
   (GitHub Actions → *Release image*, or a local `docker build` on the server — see
   `docs/operations.md`). Check the tag exists, e.g. `docker pull ghcr.io/stefanvdmark/james:v0.2.0`.
2. **The stack definition** (Compose file) is fetched from Git and run with your environment values.

A stack whose Compose file points at a tag that was never published will fail to deploy.

## Public demo stack

1. Portainer → *Stacks* → *Add stack* → *Repository*.
2. Repository URL: this repository; reference: the release branch or tag (e.g. `refs/tags/v0.2.0`
   if you tag releases); Compose path: `deploy/demo/compose.yaml`.
3. If the repository or image is private, add Git credentials and a registry (*Registries* →
   GitHub Container Registry with a read-only token).
4. Environment variables (from `deploy/demo/demo.env.example`):
   - `JAMES_TAG` — explicit version, e.g. `v0.2.0` (required)
   - `JAMES_PUBLIC_ORIGIN=https://meetjames.rumbline.eu`
   - `JAMES_HOST_PORT` — a free localhost port for the reverse proxy (default 8081)
   - `JAMES_OPERATOR_NAME`, `JAMES_CONTACT_EMAIL` — needed for the privacy notice
   - `ANTHROPIC_API_KEY` — optional; leave empty to run without live AI
   - Journal (optional): `JAMES_CMS_PROVIDER=ghost`, `JAMES_CMS_URL`, `JAMES_CMS_CONTENT_API_KEY`
   - Waiting-list e-mails (optional): `NEWSLETTER_PROVIDER=brevo` and the `BREVO_*` values from
     `docs/brevo-setup.md`. Runtime values only — *Update the stack* to apply them; no image rebuild.
5. Deploy. The stack is named `james-demo` with its own volume `james-demo-data`; it does not touch
   any existing Rumbline stack, network or database.
6. Point the existing reverse proxy at `127.0.0.1:${JAMES_HOST_PORT}` (see `docs/operations.md`).

Updating: change `JAMES_TAG` in the stack's environment and *Update the stack* (optionally *Re-pull
image*). Rolling back is the same with the previous tag (mind the schema note in operations.md).

Do not enable automatic "pull latest" — releases use explicit tags only.

## Journal CMS stack (Ghost)

A separate stack, independent of James and of any Rumbline stack:

1. *Add stack* → *Repository*, Compose path `deploy/cms/compose.yaml`, stack name `james-cms`.
2. Environment (from `deploy/cms/cms.env.example`): `GHOST_URL` (public Admin address, e.g. a
   dedicated hostname on the reverse proxy), strong `GHOST_DB_PASSWORD` and `MYSQL_ROOT_PASSWORD`,
   SMTP settings for staff sign-in codes and invites, `GHOST_HOST_PORT`.
3. Deploy, route `GHOST_URL` on the reverse proxy to `127.0.0.1:${GHOST_HOST_PORT}`, finish the
   Ghost set-up in the browser and create the "James website" integration
   (`docs/content-workflow.md` → *Production CMS*).
4. Put its Content API key into the **James** stack and update that stack.

Images are pinned (`ghost:6.80.0-alpine`, `mysql:8.4.13`). Update by changing `GHOST_TAG` after
reading Ghost's release notes and backing up both volumes. The boat never needs this stack.

## Onboard stack (Raspberry Pi)

Same flow with Compose path `deploy/onboard/compose.yaml`. The onboard stack needs the vessel
profile and mapping files on the Pi: either keep them in a host directory and set
`JAMES_CONFIG_DIR` to its absolute path (e.g. `/opt/james/config`), or adapt the volume. Required
environment: `JAMES_TAG`, `JAMES_ONBOARD_PASSWORD_HASH`, and the Signal K / Home Assistant URLs and
tokens. The image is multi-arch; arm64 is pulled automatically on the Pi.
