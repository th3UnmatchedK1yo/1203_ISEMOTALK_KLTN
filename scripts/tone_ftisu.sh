#!/usr/bin/env bash
# Two synthetic examples through the existing loopback worker. Operator only, run when idle.
set -euo pipefail
umask 077
active=$(systemctl --user show isemotalk-web.service -p WorkingDirectory --value)
[[ "$active" == "$HOME"/.local/share/isemotalk-web/release-* && -f "$active/server/src/experiments/tone.ts" ]] || { echo 'Deploy the release with the tone examples first.'; exit 1; }
cd "$active"
exec flock -n "$HOME/.local/share/isemotalk-web/experiment.lock" "$HOME/.local/isemotalk-node-24.24.0/bin/node" --import tsx server/src/experiments/tone.ts
