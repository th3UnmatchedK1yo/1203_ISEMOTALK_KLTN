#!/usr/bin/env bash
# Invoked only by the Studio web unit or the temporary preflight below.
set -eo pipefail
umask 077
cd "$(dirname "$0")/.."
conf="$HOME/.config/isemotalk"
test -s "$conf/prod.env" && test -s "$conf/inference.key" || exit 1
# Reuse the operator's existing private config, without rewriting it.
set -a
source "$conf/prod.env"
set +a
set -u
export NODE_ENV=production TRUST_PROXY=1 HOST=127.0.0.1 INFERENCE_TRANSPORT=multipart
export ISEMO_PUBLIC_ORIGIN="${ISEMO_PUBLIC_ORIGIN:-https://isemotalk.app}"
export ISEMO_DATA_DIR="${ISEMO_DATA_DIR:-$HOME/isemotalk-prod-data}"
export PORT="${PORT:-18301}"
export INFERENCE_BASE_URL="${INFERENCE_BASE_URL:-http://127.0.0.1:18801}"
[[ "$ISEMO_PUBLIC_ORIGIN" == https://isemotalk.app && "$PORT" == 18301 ]]
[[ "$ISEMO_DATA_DIR" == "$HOME/isemotalk-prod-data" && -f "$ISEMO_DATA_DIR/isemotalk.db" ]]
[[ "${INFERENCE_BASE_URL%/}" == http://127.0.0.1:18801 ]]
export ISEMO_AUDIO_MINUTES_24H="${ISEMO_AUDIO_MINUTES_24H:-180}"
export ISEMO_MAX_ACTIVE_JOBS="${ISEMO_MAX_ACTIVE_JOBS:-3}"
export PATH="$HOME/.local/isemotalk-node-24.24.0/bin:$PATH"
INFERENCE_API_KEY=$(<"$conf/inference.key")
export INFERENCE_API_KEY
test -n "$INFERENCE_API_KEY"
test -f dist/index.html
if [[ "${1:-}" == preflight ]]; then
  export ISEMO_DATA_DIR="$2" PORT="$3"
  [[ -s "$2/isemotalk.db" && "$3" != 18301 ]]
  # Check connectivity with the deployed worker. No inference request.
  node --input-type=module <<'JS'
const url = new URL('/v1/health', process.env.INFERENCE_BASE_URL)
const r = await fetch(url, { headers: { 'X-API-Key': process.env.INFERENCE_API_KEY.trim() }, redirect:'error', signal: AbortSignal.timeout(10000) })
if(!r.ok) throw Error('Worker health HTTP ' + r.status)
await r.json()
JS
  # Even if a pending job unexpectedly appears in the copy, keep it off the GPU.
  export INFERENCE_BASE_URL=http://127.0.0.1:1
fi
exec "$HOME/.local/isemotalk-node-24.24.0/bin/node" --import tsx server/src/index.ts
