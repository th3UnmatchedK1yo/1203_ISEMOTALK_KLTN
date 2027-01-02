#!/usr/bin/env bash
# Launch the CLI from the deployed release with its pinned modules. No torch process here.
set -euo pipefail
umask 077
inspect=false
for arg in "$@"; do
  if [[ "$arg" == --inspect ]]; then inspect=true; fi
done
if ! "$inspect"; then
  [[ ${ISEMO_BATCH_PORT:-} == 18802 && -n ${ISEMO_BATCH_KEY:-} ]] || { echo "Use a private batch worker on 18802"; exit 2; }
fi
active=$(systemctl --user show isemotalk-web.service -p WorkingDirectory --value)
[[ "$active" == "$HOME"/.local/share/isemotalk-web/release-* && -f "$active/server/src/experiments/cli.ts" ]] ||
  { echo "Deploy the version containing the experiment runner first."; exit 1; }
if ! "$inspect"; then
  grep -q ISEMO_BATCH_PORT "$active/server/src/experiments/run.ts" || { echo "Unsafe legacy runner"; exit 2; }
fi
for arg in "$@"; do
  if [[ "$arg" == --out=* || "$arg" == --root=* || "$arg" == --exclude-ids=* ]]; then echo 'Use --out, --root or --exclude-ids with a separate absolute path'; exit 2; fi
done
args=("$@")
for ((i=0;i<$#;i++)); do
  if [[ "${args[i]}" == --out || "${args[i]}" == --root || "${args[i]}" == --exclude-ids ]]; then
    [[ "${args[i+1]:-}" == /* ]] || { echo 'Use absolute paths'; exit 2; }
  fi
done
export ISEMO_LAB_BUILD=$(basename "$active" | cut -d- -f2)
cd "$active"
exec flock -n "$HOME/.local/share/isemotalk-web/experiment.lock" "$HOME/.local/isemotalk-node-24.24.0/bin/node" --import tsx server/src/experiments/cli.ts "$@"
