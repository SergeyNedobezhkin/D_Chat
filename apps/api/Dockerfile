# syntax=docker/dockerfile:1.7

FROM node:22.18.0-bookworm-slim AS dependencies

ENV NPM_CONFIG_AUDIT=false \
    NPM_CONFIG_FUND=false \
    NPM_CONFIG_UPDATE_NOTIFIER=false

WORKDIR /workspace

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates openssl \
    && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/package.json
COPY packages/contracts/package.json packages/contracts/package.json

RUN --mount=type=cache,target=/root/.npm \
    npm ci

FROM dependencies AS build

COPY apps/api apps/api
COPY packages/contracts packages/contracts

RUN npm run contracts:build \
    && npm run api:prisma:generate \
    && npm run api:build

FROM build AS production-dependencies

RUN npm prune --omit=dev --workspaces --include-workspace-root \
    && npm cache clean --force

FROM build AS api-migrate

ENV NODE_ENV=production

USER node

ENTRYPOINT ["node", "node_modules/prisma/build/index.js", "migrate", "deploy", "--schema", "apps/api/prisma/schema.prisma"]

FROM node:22.18.0-bookworm-slim AS api

ENV NODE_ENV=production \
    PORT=3001

WORKDIR /app

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates openssl \
    && rm -rf /var/lib/apt/lists/*

COPY --from=production-dependencies /workspace/node_modules ./node_modules
COPY --from=build /workspace/apps/api/package.json ./apps/api/package.json
COPY --from=build /workspace/apps/api/dist ./apps/api/dist
COPY --from=build /workspace/packages/contracts/package.json ./packages/contracts/package.json
COPY --from=build /workspace/packages/contracts/dist ./packages/contracts/dist

USER node

EXPOSE 3001

CMD ["node", "apps/api/dist/main.js"]
