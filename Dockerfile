# syntax=docker/dockerfile:1.7

FROM node:22.18.0-bookworm-slim AS dependencies

ENV NPM_CONFIG_AUDIT=false \
    NPM_CONFIG_FUND=false \
    NPM_CONFIG_UPDATE_NOTIFIER=false

WORKDIR /workspace

COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/package.json
COPY packages/contracts/package.json packages/contracts/package.json

RUN --mount=type=cache,id=dchat-web-npm-v2,target=/root/.npm,sharing=locked \
    npm ci --workspaces=false --prefer-offline --no-audit --no-fund

FROM dependencies AS build

COPY . .

RUN npm run build

FROM node:22.18.0-bookworm-slim AS runtime-dependencies

ENV NPM_CONFIG_AUDIT=false \
    NPM_CONFIG_FUND=false \
    NPM_CONFIG_UPDATE_NOTIFIER=false

WORKDIR /runtime

# The application bundle has no external Node dependencies. The container only
# needs Wrangler to host the built worker and the local D1 database.
RUN --mount=type=cache,id=dchat-timeweb-runtime-npm-v3,target=/root/.npm,sharing=locked \
    npm install --omit=dev --include=optional --no-package-lock --no-save --prefer-offline --no-audit --no-fund \
      wrangler@4.120.1 @cloudflare/workerd-linux-64@1.20260804.1 \
    && node -e "require('workerd')"

FROM node:22.18.0-bookworm-slim AS runtime

ENV NODE_ENV=production \
    PORT=3000 \
    MINIFLARE_REGISTRY_PATH=/tmp/miniflare-registry \
    WRANGLER_SEND_METRICS=false \
    WRANGLER_HOME=/tmp/wrangler-home \
    WRANGLER_LOG_PATH=/tmp/wrangler.log \
    XDG_CONFIG_HOME=/tmp/xdg-config

WORKDIR /app

COPY --from=runtime-dependencies /runtime/node_modules ./node_modules
COPY --from=build /workspace/package.json ./package.json
COPY --from=build /workspace/dist ./dist
COPY --from=build /workspace/drizzle ./migrations
COPY docker/web-entrypoint.sh /usr/local/bin/dchat-web
COPY docker/write-worker-env.mjs /usr/local/lib/dchat/write-worker-env.mjs
COPY docker/run-worker.mjs /usr/local/lib/dchat/run-worker.mjs
COPY docker/libsql-proxy.mjs /usr/local/lib/dchat/libsql-proxy.mjs
COPY docker/s3-proxy.mjs /usr/local/lib/dchat/s3-proxy.mjs
COPY docker/d1-baseline.sql /usr/local/lib/dchat/d1-baseline.sql
COPY docker/healthcheck.mjs /usr/local/lib/dchat/healthcheck.mjs

RUN mkdir -p \
      /data/wrangler \
      /app/.wrangler \
      /app/dist/server/.wrangler \
      /app/node_modules/.mf \
    && chown -R node:node \
      /data/wrangler \
      /app/.wrangler \
      /app/dist/server/.wrangler \
      /app/node_modules/.mf \
    && chmod 0555 /usr/local/bin/dchat-web \
    && chmod 0444 /usr/local/lib/dchat/write-worker-env.mjs \
    && chmod 0444 /usr/local/lib/dchat/run-worker.mjs \
    && chmod 0444 /usr/local/lib/dchat/libsql-proxy.mjs \
    && chmod 0444 /usr/local/lib/dchat/s3-proxy.mjs \
    && chmod 0444 /usr/local/lib/dchat/d1-baseline.sql

USER node

EXPOSE 3000

HEALTHCHECK --interval=10s --timeout=5s --start-period=60s --retries=6 \
  CMD ["node", "/usr/local/lib/dchat/healthcheck.mjs"]

ENTRYPOINT ["/usr/local/bin/dchat-web"]
