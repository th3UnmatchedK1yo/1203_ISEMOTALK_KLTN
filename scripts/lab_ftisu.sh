#!/usr/bin/env bash
# Launch the CLI from the deployed release with its pinned modules. No torch process here.
set -euo pipefail
umask 077
active=$(systemctl --user show isemotalk-web.service -p WorkingDirectory --value)
[[ "$active" == "$HOME"/.local/share/isemotalk-web/release-* && -f "$active/server/src/experiments/cli.ts" ]] ||
  { echo "Deploy the version containing the experiment runner first."; exit 1; }
for arg in "$@"; do
  if [[ "$arg" == --out=* || "$arg" == --root=* ]]; then echo 'Use --out /absolute/path or --root /absolute/path'; exit 2; fi
done
args=("$@")
for ((i=0;i<$#;i++)); do
  if [[ "${args[i]}" == --out || "${args[i]}" == --root ]]; then
    [[ "${args[i+1]:-}" == /* ]] || { echo 'Use absolute paths'; exit 2; }
  fi
done
ISEMO_LAB_BUILD=$(basename "$active" | cut -d- -f2)
export ISEMO_LAB_BUILD
cd "$active"
exec flock -n "$HOME/.local/share/isemotalk-web/experiment.lock" "$HOME/.local/isemotalk-node-24.24.0/bin/node" --import tsx server/src/experiments/cli.ts "$@"
