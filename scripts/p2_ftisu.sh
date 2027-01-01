#!/usr/bin/env bash
# One run, independent result logs. No web or worker restart.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
git diff --quiet HEAD -- scripts/ server/src/ shared/ inference/app/ package.json package-lock.json || { echo '[STOP] Modified checkout'; exit 1; }
python3 -IB scripts/p2_ops.py stop-cpu
out=$(mktemp -d "$HOME/p2-run-XXXXXXXX")
echo "[OUT] $out"
git rev-parse HEAD >"$out/revision"
run_stage() {
  local name="$1"
  shift
  if "$@" >"$out/$name.log" 2>&1; then
    echo "[PASS] $name"
  else
    echo "[FAIL] $name"
    return 1
  fi
}
run_stage inventory python3 -IB scripts/p2_ops.py inventory &
inv=$!
run_stage cached bash scripts/p3_ftisu.sh cached &
cache=$!
status=0
run_stage datahive bash scripts/p3_ftisu.sh gpu &
dh=$!
wait "$cache" || status=1
sed -n '/experimental contrast/,$p; /\[STOP\]/p' "$out/cached.log"
wait "$inv" || status=1
wait "$dh" || status=1
cat "$out/datahive.log"
# Keep CPU work and other CUDA jobs out of timed measurements.
run_stage exp2 bash scripts/p3_ftisu.sh exp2 || status=1
cat "$out/exp2.log"
echo "[LOGS] $out"
exit "$status"
