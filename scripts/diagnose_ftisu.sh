#!/usr/bin/env bash
# Run an offline checkout against the installed dependencies. No web switch, uploads, keys or GPU.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
[[ $# -ge 2 && $# -le 3 && "$1" = /* && "$2" = /* && ( $# -eq 2 || "$3" = /* ) ]] || { echo 'Expected absolute paths: PILOT_DIR NEW_DIR [ROLES_CSV]'; exit 2; }
active=$(systemctl --user show isemotalk-web.service -p WorkingDirectory --value)
[[ "$active" == "$HOME"/.local/share/isemotalk-web/release-* && -d "$active/node_modules/tsx" ]]
cmp package-lock.json "$active/package-lock.json" || { echo "The deployed dependency lock differs"; exit 1; }
ISEMO_LAB_BUILD=$(git rev-parse --short=12 HEAD)
export ISEMO_LAB_BUILD
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
git archive HEAD server/src shared package.json scripts/mono_pilot.py inference/app/mono_roles.py | tar xf - -C "$tmp"
ln -s "$active/node_modules" "$tmp/node_modules"
cd "$tmp"
export OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=1
"$HOME/.local/isemotalk-node-24.24.0/bin/node" --import tsx server/src/experiments/diagnose.ts "$@"
