#!/usr/bin/env bash
# Private CPU experiments. No production switch, worker request or model replacement.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
py=python3
if ! "$py" -I -c 'import numpy' 2>/dev/null; then py="$HOME/isemo-lab-venv/bin/python"; fi
"$py" -I -c 'import numpy'
export ISEMO_LAB_PYTHON="$py" OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=1 MKL_NUM_THREADS=1
target=$(mktemp -d "$HOME/field-XXXXXXXX")
echo "Private outputs $target"
rc=0
bash scripts/diagnose_ftisu.sh "$HOME/ov-pilot01" "$target/roles" || { echo '[STOP] OneVoice diagnosis'; rc=1; }
"$py" -I -u scripts/allosat.py "$HOME/private-allosat/corpus" --tune --out "$target/fr-dev.json" || { echo '[STOP] AlloSat dev'; rc=1; }
exit "$rc"
