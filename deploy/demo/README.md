# Public demo deployment

`compose.yaml` runs the landing page, demo, API and waiting list as one container
(`james-demo`) with one persistent volume (`james-demo-data`). It publishes port 8080 of the
container on `127.0.0.1:8081` for the existing reverse proxy.

```bash
cp deploy/demo/demo.env.example deploy/demo/demo.env
```

Edit `deploy/demo/demo.env` (keep it out of Git), then:

```bash
docker compose -f deploy/demo/compose.yaml --env-file deploy/demo/demo.env up -d
```

Before the first deployment, publish or build the image (see `docs/operations.md`).

## Operator checklist (not done as part of this milestone)

- [ ] **Operator details missing:** set `JAMES_OPERATOR_NAME` and `JAMES_CONTACT_EMAIL`. Until then the
      privacy notice says the details will be published before launch. Have the privacy text
      (`apps/site/src/privacy.tsx`) reviewed for your jurisdiction.
- [ ] Publish image `ghcr.io/<owner>/james:<version>` (release workflow) or build locally.
- [ ] DNS for `meetjames.rumbline.eu` and a TLS certificate on the reverse proxy.
- [ ] Reverse-proxy route incl. WebSocket upgrade for `/api/v1/ws`, `JAMES_TRUST_PROXY=1`.
- [ ] Decide whether to enable live AI: dedicated provider key with a spend limit, `JAMES_AI_DAILY_CAP`.
- [ ] Scheduled backups of the `james-demo-data` volume (`backup` CLI command).
- [ ] Optional journal: deploy `deploy/cms` and set `JAMES_CMS_*` (`docs/content-workflow.md`).
- [ ] Optional Brevo: list, DOI template, sender, API key, then `NEWSLETTER_PROVIDER=brevo` (`docs/brevo-setup.md`).
- [ ] Review the privacy notice (it names Brevo as the e-mail service from consent version `2026-12-02.v2`).

Security defaults in the Compose file: non-root, read-only root filesystem, all capabilities
dropped, `no-new-privileges`, memory/CPU/PID limits, bounded logs, no Docker socket.
