# syntax=docker/dockerfile:1

ARG NODE_VERSION=24.18.0-alpine3.24
ARG NODE_DIGEST=sha256:a0b9bf06e4e6193cf7a0f58816cc935ff8c2a908f81e6f1a95432d679c54fbfd
ARG PNPM_VERSION=11.14.0

FROM node:${NODE_VERSION}@${NODE_DIGEST} AS base
ARG PNPM_VERSION
RUN apk add --no-cache tzdata gcompat \
    && corepack enable \
    && corepack prepare pnpm@${PNPM_VERSION} --activate
ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    CI=1
WORKDIR /app

FROM node:${NODE_VERSION}@${NODE_DIGEST} AS runtime
RUN apk upgrade --no-cache \
    && apk add --no-cache tini tzdata gcompat \
    && rm -rf /usr/local/lib/node_modules/npm \
              /usr/local/lib/node_modules/corepack \
              /usr/local/bin/npm /usr/local/bin/npx \
              /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg \
              /opt/yarn-* \
    && addgroup --system --gid 1001 appgroup \
    && adduser --system --uid 1001 --ingroup appgroup appuser \
    && install -d -o appuser -g appgroup -m 0750 /var/lib/app/storage /var/lib/app/upload-spool
WORKDIR /app
USER appuser
STOPSIGNAL SIGTERM
ENTRYPOINT ["/sbin/tini", "--"]

FROM base AS workspace
ENV CI=true \
    NX_DAEMON=false \
    NX_NO_CLOUD=true \
    NX_CACHE_DIRECTORY=/nx/cache \
    NX_WORKSPACE_DATA_DIRECTORY=/nx/workspace-data
COPY pnpm-lock.yaml pnpm-workspace.yaml .npmrc* ./
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm config set store-dir /pnpm/store \
    && pnpm fetch --frozen-lockfile
COPY . .
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm config set store-dir /pnpm/store \
    && pnpm install --offline --frozen-lockfile
RUN pnpm prisma generate

FROM workspace AS build-prod
ENV NODE_ENV=production
RUN --mount=type=cache,id=nx-v24-linux,target=/nx,sharing=locked \
    --mount=type=cache,id=webpack-cache-linux-v2,target=/app/.cache/webpack,sharing=locked \
    pnpm nx run-many --target=build --projects=api,worker,scheduler,migration \
      --configuration=production --output-style=static

FROM workspace AS build-dev
ENV NODE_ENV=development
RUN --mount=type=cache,id=nx-v24-linux,target=/nx,sharing=locked \
    --mount=type=cache,id=webpack-cache-linux-v2,target=/app/.cache/webpack,sharing=locked \
    pnpm nx run-many --target=build --projects=api,worker,scheduler \
      --configuration=development --output-style=static

FROM workspace AS build-migration-dev
ENV NODE_ENV=production
RUN --mount=type=cache,id=nx-v24-linux,target=/nx,sharing=locked \
    --mount=type=cache,id=webpack-cache-linux-v2,target=/app/.cache/webpack,sharing=locked \
    pnpm nx build migration --configuration=production --output-style=static

FROM base AS runtime-deps
ENV NODE_ENV=production
COPY --from=build-prod /app/dist/apps/api/package.json ./api.json
COPY --from=build-prod /app/dist/apps/worker/package.json ./worker.json
COPY --from=build-prod /app/dist/apps/scheduler/package.json ./scheduler.json
COPY pnpm-workspace.yaml pnpm-lock.yaml ./
COPY docker/merge-service-manifests.mjs ./merge-service-manifests.mjs
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    node merge-service-manifests.mjs api.json worker.json scheduler.json \
    && pnpm config set store-dir /pnpm/store \
    && pnpm install --prod --ignore-scripts --no-frozen-lockfile --config.auto-install-peers=false \
    && find node_modules/.pnpm -path '*/@prisma/client/runtime/*' \
         \( -name '*sqlserver*' -o -name '*sqlite*' -o -name '*mysql*' -o -name '*cockroachdb*' \) -delete

FROM base AS runtime-dev-deps
ENV NODE_ENV=production
COPY --from=build-dev /app/dist/apps/api/package.json ./api.json
COPY --from=build-dev /app/dist/apps/worker/package.json ./worker.json
COPY --from=build-dev /app/dist/apps/scheduler/package.json ./scheduler.json
COPY pnpm-workspace.yaml pnpm-lock.yaml ./
COPY docker/merge-service-manifests.mjs ./merge-service-manifests.mjs
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    node merge-service-manifests.mjs api.json worker.json scheduler.json \
    && pnpm config set store-dir /pnpm/store \
    && pnpm install --prod --ignore-scripts --no-frozen-lockfile --config.auto-install-peers=false \
    && find node_modules/.pnpm -path '*/@prisma/client/runtime/*' \
         \( -name '*sqlserver*' -o -name '*sqlite*' -o -name '*mysql*' -o -name '*cockroachdb*' \) -delete

FROM base AS migration-deps
ENV NODE_ENV=production
COPY --from=build-prod /app/dist/apps/migration/package.json ./
COPY pnpm-workspace.yaml pnpm-lock.yaml ./
COPY prisma ./prisma
COPY prisma.config.ts ./prisma.config.ts
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm config set store-dir /pnpm/store \
    && pnpm install --prod --ignore-scripts --no-frozen-lockfile \
         --config.auto-install-peers=false --config.strict-peer-dependencies=false \
    && pnpm prisma generate \
    && find node_modules/.pnpm -path '*/@prisma/client/runtime/*' \
         \( -name '*sqlserver*' -o -name '*sqlite*' -o -name '*mysql*' -o -name '*cockroachdb*' \) -delete

FROM base AS migration-dev-deps
ENV NODE_ENV=production
COPY --from=build-migration-dev /app/dist/apps/migration/package.json ./
COPY pnpm-workspace.yaml pnpm-lock.yaml ./
COPY prisma ./prisma
COPY prisma.config.ts ./prisma.config.ts
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm config set store-dir /pnpm/store \
    && pnpm install --prod --ignore-scripts --no-frozen-lockfile \
         --config.auto-install-peers=false --config.strict-peer-dependencies=false \
    && pnpm prisma generate \
    && find node_modules/.pnpm -path '*/@prisma/client/runtime/*' \
         \( -name '*sqlserver*' -o -name '*sqlite*' -o -name '*mysql*' -o -name '*cockroachdb*' \) -delete

FROM runtime AS app
ENV NODE_ENV=production \
    PORT=3000
COPY --from=runtime-deps --chown=appuser:appgroup /app/node_modules ./node_modules
COPY --from=build-prod --chown=appuser:appgroup /app/dist/apps/api ./dist/apps/api
COPY --from=build-prod --chown=appuser:appgroup /app/dist/apps/worker ./dist/apps/worker
COPY --from=build-prod --chown=appuser:appgroup /app/dist/apps/scheduler ./dist/apps/scheduler
EXPOSE 3000
LABEL org.opencontainers.image.title="nestjs-fastify-nx-app" \
      org.opencontainers.image.description="Production image for the api, worker and scheduler processes (one image, per-service command)." \
      org.opencontainers.image.licenses="MIT" \
      org.opencontainers.image.vendor="nestjs-fastify-nx"
CMD ["sh", "-c", "echo 'Set the container command to node dist/apps/<api|worker|scheduler>/main.js' >&2; exit 64"]

FROM runtime AS app-dev
ENV NODE_ENV=development \
    PORT=3000
COPY --from=runtime-dev-deps --chown=appuser:appgroup /app/node_modules ./node_modules
COPY --from=build-dev --chown=appuser:appgroup /app/dist/apps/api ./dist/apps/api
COPY --from=build-dev --chown=appuser:appgroup /app/dist/apps/worker ./dist/apps/worker
COPY --from=build-dev --chown=appuser:appgroup /app/dist/apps/scheduler ./dist/apps/scheduler
EXPOSE 3000 9229
CMD ["node", "dist/apps/api/main.js"]

FROM runtime AS migration
ENV NODE_ENV=production
COPY --from=migration-deps --chown=appuser:appgroup /app/node_modules ./node_modules
COPY --from=build-prod --chown=appuser:appgroup /app/dist/apps/migration ./dist
COPY --from=build-prod --chown=appuser:appgroup /app/prisma ./prisma
COPY --from=build-prod --chown=appuser:appgroup /app/prisma.config.ts ./prisma.config.ts
COPY --chown=appuser:appgroup package.json ./package.json
LABEL org.opencontainers.image.title="nestjs-fastify-nx-migration" \
      org.opencontainers.image.description="One-shot Prisma migrate + optional admin seed." \
      org.opencontainers.image.licenses="MIT" \
      org.opencontainers.image.vendor="nestjs-fastify-nx"
CMD ["sh", "-c", "DATABASE_URL=\"${DATABASE_DIRECT_URL:-$DATABASE_URL}\" node dist/main.js"]

FROM runtime AS migration-dev
ENV NODE_ENV=production
COPY --from=migration-dev-deps --chown=appuser:appgroup /app/node_modules ./node_modules
COPY --from=build-migration-dev --chown=appuser:appgroup /app/dist/apps/migration ./dist
COPY --from=build-migration-dev --chown=appuser:appgroup /app/prisma ./prisma
COPY --from=build-migration-dev --chown=appuser:appgroup /app/prisma.config.ts ./prisma.config.ts
COPY --chown=appuser:appgroup package.json ./package.json
CMD ["sh", "-c", "DATABASE_URL=\"${DATABASE_DIRECT_URL:-$DATABASE_URL}\" node dist/main.js"]
