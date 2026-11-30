# Agentic Operations — implementation sandbox (ADR-0013, Phase 6).
#
# Runs ONLY the fixed checks (typecheck, lint, unit tests, format) over a copy
# of the agent's working tree. The container runs with --network none, without
# secrets or .env, as the unprivileged "node" user, with the source mounted
# read-only. Dependencies and Prisma engines are fetched HERE, at build time
# (the only moment with network); at run time the source is copied over them
# and nothing is downloaded. A change to the lockfile makes the setup fail on
# purpose: agents cannot add or change dependencies.
#
# Built by `pnpm --filter @creditflow/api sandbox:build`, which prepares a
# context containing only the package manifests and the lockfile.
FROM node:24-bookworm-slim

ENV PNPM_HOME=/pnpm \
    CI=true \
    NODE_ENV=test \
    AI_PROVIDER=disabled \
    PRISMA_HIDE_UPDATE_MESSAGE=1
RUN apt-get update \
 && apt-get install -y --no-install-recommends openssl ca-certificates git \
 && rm -rf /var/lib/apt/lists/* \
 && corepack enable && corepack prepare pnpm@11.8.0 --activate \
 && mkdir -p /pnpm /deps && chown -R node:node /pnpm /deps

USER node
WORKDIR /deps
COPY --chown=node:node manifests/ ./
# Lifecycle scripts stay off; the Prisma client is generated at run time from the
# copied schema, with the engines downloaded below.
RUN pnpm config set store-dir /pnpm/store \
 && pnpm install --frozen-lockfile --ignore-scripts \
 && cp pnpm-lock.yaml /pnpm/lockfile.baseline \
 && cd apps/api && pnpm exec prisma --version
