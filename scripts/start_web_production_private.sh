#!/usr/bin/env bash
# Same-origin HTTPS origin required for production login; no external tunnel is started here.
set -euo pipefail
cd "$(dirname "$0")/.."
: "${INFERENCE_API_KEY:?Use same random key as private inference service}"
: "${ISEMO_DATA_DIR:?Choose a fresh private demo data directory, outside repository}"
: "${ISEMO_PUBLIC_ORIGIN:?Provide your canonical HTTPS origin without trailing slash}"
export NODE_ENV=production HOST=127.0.0.1 PORT="${PORT:-3001}" TRUST_PROXY=1
export INFERENCE_BASE_URL="${INFERENCE_BASE_URL:-http://127.0.0.1:8001}" INFERENCE_TRANSPORT=multipart
# First start also requires distinct ISEMO_ADMIN_PASSWORD and ISEMO_QA_PASSWORD, 12+ chars.
# Existing users are NOT reset when passwords in the environment change.
test -f dist/index.html
exec ./node_modules/.bin/tsx server/src/index.ts
