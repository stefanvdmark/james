# syntax=docker/dockerfile:1.7
#
# James — single-service image (API + landing page + dashboard on one port).
#
#   docker build -t james:local .
#
# Multi-arch (amd64 + arm64): see docs/operations.md. The JavaScript build runs once on
# the build platform; only the native SQLite binding is compiled per target platform.

ARG NODE_VERSION=24.23.0

# ---------------------------------------------------------------------------
# 1. Build frontends and bundle the server (platform independent)
# ---------------------------------------------------------------------------
FROM --platform=$BUILDPLATFORM node:${NODE_VERSION}-bookworm-slim AS build
WORKDIR /src
RUN --mount=type=secret,id=extra_ca,required=false \
    if [ -f /run/secrets/extra_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/extra_ca; fi; \
    npm install -g pnpm@10.28.0 --no-fund --no-audit
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc tsconfig.base.json ./
COPY apps/core/package.json apps/core/
COPY apps/dashboard/package.json apps/dashboard/
COPY apps/site/package.json apps/site/
COPY packages/shared/package.json packages/shared/
COPY packages/ui/package.json packages/ui/
# Optional extra CA for build environments behind a TLS-inspecting proxy:
#   docker build --secret id=extra_ca,src=/path/to/ca.pem ...
RUN --mount=type=secret,id=extra_ca,required=false \
    if [ -f /run/secrets/extra_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/extra_ca; fi; \
    pnpm install --frozen-lockfile --ignore-scripts
COPY packages ./packages
COPY apps ./apps
COPY fixtures ./fixtures
RUN pnpm --filter @james/site --filter @james/dashboard build && pnpm --filter @james/core build

# ---------------------------------------------------------------------------
# 2. Production dependencies for the target platform (native better-sqlite3)
# ---------------------------------------------------------------------------
FROM node:${NODE_VERSION}-bookworm AS deps
WORKDIR /src
RUN --mount=type=secret,id=extra_ca,required=false \
    if [ -f /run/secrets/extra_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/extra_ca; fi; \
    npm install -g pnpm@10.28.0 --no-fund --no-audit
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY apps/core/package.json apps/core/
COPY apps/dashboard/package.json apps/dashboard/
COPY apps/site/package.json apps/site/
COPY packages/shared/package.json packages/shared/
COPY packages/ui/package.json packages/ui/
RUN --mount=type=secret,id=extra_ca,required=false \
    if [ -f /run/secrets/extra_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/extra_ca; fi; \
    pnpm --filter @james/core deploy --prod --legacy /out \
 && node -e "const D=require('/out/node_modules/better-sqlite3'); new D(':memory:').prepare('select 1').get()"

# ---------------------------------------------------------------------------
# 3. Runtime
# ---------------------------------------------------------------------------
FROM node:${NODE_VERSION}-bookworm-slim AS runtime
ARG JAMES_VERSION=0.2.0
ARG VCS_REF=unknown
LABEL org.opencontainers.image.title="James" \
      org.opencontainers.image.description="James — onboard boat companion by Rumbline (demo and onboard modes)" \
      org.opencontainers.image.vendor="Rumbline" \
      org.opencontainers.image.version="${JAMES_VERSION}" \
      org.opencontainers.image.revision="${VCS_REF}" \
      org.opencontainers.image.source="https://github.com/stefanvdmark/james"

ENV NODE_ENV=production \
    JAMES_HOST=0.0.0.0 \
    JAMES_PORT=8080 \
    JAMES_DATA_DIR=/data \
    JAMES_FIXTURES_DIR=/app/fixtures \
    JAMES_CONTENT_DIR=/app/content \
    JAMES_STATIC_DIR=/app/public

WORKDIR /app
COPY --from=deps /out/node_modules ./node_modules
COPY --from=build /src/apps/core/dist ./dist
COPY --from=build /src/apps/core/public ./public
COPY --from=build /src/fixtures ./fixtures
# Story, roadmap and starter drafts (version-controlled content; see docs/content-workflow.md).
COPY content ./content
RUN mkdir -p /data && chown node:node /data

USER node
VOLUME ["/data"]
EXPOSE 8080
STOPSIGNAL SIGTERM
# Readiness: process up and database reachable. Adapter outages are reported, not fatal.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.JAMES_PORT||8080)+'/api/v1/health/ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["node", "--enable-source-maps", "dist/server.mjs"]
