#!/bin/sh
set -eu

node /usr/local/lib/dchat/write-worker-env.mjs

if [ "${DCHAT_REQUIRE_DURABLE_STORAGE:-disabled}" = "enabled" ]; then
  if [ -z "${DCHAT_LIBSQL_URL:-}" ] || \
    [ -z "${DCHAT_S3_ENDPOINT:-}" ] || \
    [ -z "${DCHAT_S3_BUCKET:-}" ] || \
    [ -z "${DCHAT_S3_ACCESS_KEY_ID:-}" ] || \
    [ -z "${DCHAT_S3_SECRET_ACCESS_KEY:-}" ]; then
    echo "Durable storage is required, but libSQL or S3 configuration is incomplete." >&2
    exit 78
  fi
fi

if [ -n "${DCHAT_S3_ENDPOINT:-}" ]; then
  rm -f /tmp/dchat-s3-proxy.ready
  node /usr/local/lib/dchat/s3-proxy.mjs &
  S3_PROXY_PID=$!
  S3_PROXY_ATTEMPT=0
  while [ ! -f /tmp/dchat-s3-proxy.ready ]; do
    if ! kill -0 "$S3_PROXY_PID" 2>/dev/null; then
      wait "$S3_PROXY_PID"
      exit $?
    fi
    S3_PROXY_ATTEMPT=$((S3_PROXY_ATTEMPT + 1))
    if [ "$S3_PROXY_ATTEMPT" -ge 100 ]; then
      echo "S3 transport proxy did not become ready." >&2
      exit 78
    fi
    sleep 0.1
  done
fi

WRANGLER="./node_modules/wrangler/bin/wrangler.js"
MIGRATION_CONFIG="/tmp/dchat-migrations-wrangler.json"
PERSISTENCE_ROOT="/data/wrangler"

if [ -z "${DCHAT_LIBSQL_URL:-}" ]; then
# schema-init predates Wrangler-managed migrations. The baseline only records a
# migration when all of its durable schema is already present, so old volumes
# receive just the missing migrations and fresh volumes still start at 0000.
BASELINE_LOG="/tmp/dchat-baseline.log"
set +e
CI=1 timeout --signal=TERM --kill-after=2s 120s node "$WRANGLER" d1 execute DB \
  --local \
  --config "$MIGRATION_CONFIG" \
  --persist-to "$PERSISTENCE_ROOT" \
  --file /usr/local/lib/dchat/d1-baseline.sql >"$BASELINE_LOG" 2>&1
BASELINE_STATUS=$?
set -e
cat "$BASELINE_LOG"

# Wrangler can keep its local Miniflare process alive after printing the complete
# successful D1 result. Accept only that known timeout shape; incomplete or failed
# output still stops the container before the application is exposed.
if [ "$BASELINE_STATUS" -ne 0 ]; then
  if [ "$BASELINE_STATUS" -ne 124 ] || \
    ! grep -q '"success": true' "$BASELINE_LOG" || \
    grep -q '"success": false' "$BASELINE_LOG" || \
    ! tail -n 1 "$BASELINE_LOG" | grep -q '^]$'; then
    exit "$BASELINE_STATUS"
  fi
fi

MIGRATIONS_LOG="/tmp/dchat-migrations.log"
LAST_MIGRATION="$(node -e 'const fs=require("node:fs");const j=JSON.parse(fs.readFileSync("/app/migrations/meta/_journal.json","utf8"));process.stdout.write(j.entries.at(-1)?.tag||"")')"
set +e
CI=1 timeout --signal=TERM --kill-after=2s 120s node "$WRANGLER" d1 migrations apply DB \
  --local \
  --config "$MIGRATION_CONFIG" \
  --persist-to "$PERSISTENCE_ROOT" >"$MIGRATIONS_LOG" 2>&1
MIGRATIONS_STATUS=$?
set -e
cat "$MIGRATIONS_LOG"

if [ "$MIGRATIONS_STATUS" -ne 0 ]; then
  if [ "$MIGRATIONS_STATUS" -ne 124 ]; then
    exit "$MIGRATIONS_STATUS"
  fi
  if ! grep -q 'No migrations to apply' "$MIGRATIONS_LOG" && \
    ! grep -F "$LAST_MIGRATION.sql" "$MIGRATIONS_LOG" | grep -q '✅'; then
    exit "$MIGRATIONS_STATUS"
  fi
fi

else
  rm -f /tmp/dchat-libsql-proxy.ready
  node /usr/local/lib/dchat/libsql-proxy.mjs &
  LIBSQL_PROXY_PID=$!
  LIBSQL_PROXY_ATTEMPT=0
  while [ ! -f /tmp/dchat-libsql-proxy.ready ]; do
    if ! kill -0 "$LIBSQL_PROXY_PID" 2>/dev/null; then
      wait "$LIBSQL_PROXY_PID"
      exit $?
    fi
    LIBSQL_PROXY_ATTEMPT=$((LIBSQL_PROXY_ATTEMPT + 1))
    if [ "$LIBSQL_PROXY_ATTEMPT" -ge 100 ]; then
      echo "libSQL transport proxy did not become ready." >&2
      exit 78
    fi
    sleep 0.1
  done
  echo "DCHAT_LIBSQL_URL is configured; remote durable schema will be verified by DChat."
fi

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

exec node /usr/local/lib/dchat/run-worker.mjs "$@"
