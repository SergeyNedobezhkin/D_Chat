#!/bin/sh
set -eu

node /usr/local/lib/dchat/write-worker-env.mjs

WRANGLER="./node_modules/wrangler/bin/wrangler.js"
MIGRATION_CONFIG="/tmp/dchat-migrations-wrangler.json"
PERSISTENCE_ROOT="/data/wrangler"

# schema-init predates Wrangler-managed migrations. The baseline only records a
# migration when all of its durable schema is already present, so old volumes
# receive just the missing migrations and fresh volumes still start at 0000.
CI=1 node "$WRANGLER" d1 execute DB \
  --local \
  --config "$MIGRATION_CONFIG" \
  --persist-to "$PERSISTENCE_ROOT" \
  --file /usr/local/lib/dchat/d1-baseline.sql

CI=1 node "$WRANGLER" d1 migrations apply DB \
  --local \
  --config "$MIGRATION_CONFIG" \
  --persist-to "$PERSISTENCE_ROOT"

set -- \
  node "$WRANGLER" dev \
  --local \
  --config dist/server/wrangler.json \
  --ip 0.0.0.0 \
  --port "${PORT:-3000}" \
  --persist-to "$PERSISTENCE_ROOT" \
  --log-level warn \
  --show-interactive-dev-session=false \
  --env-file /tmp/dchat-worker.env

exec "$@"
