#!/usr/bin/env bash
# No deploy, process restart, source of deployment secrets or GPU traffic.
set -euo pipefail
umask 077
root=$(cd "$(dirname "$0")/.." && pwd)
usage() {
  echo 'Usage: bash scripts/qa_ftisu.sh census [calls.txt] | prepare CALLS NEW_DIR | score DIR' >&2
  exit 2
}
case "${1:-}" in
  census)
    [[ $# -le 2 ]] || usage
    if [[ $# -eq 2 ]]; then
      [[ -s "$2" ]] || { echo 'Missing call list' >&2; exit 1; }
      list=("$(realpath "$2")")
    else
      list=()
    fi
    db="$HOME/isemotalk-prod-data/isemotalk.db"
    runtime="$HOME/.local/isemotalk-node-24.24.0/bin/node"
    active=$(systemctl --user show isemotalk-web.service -p WorkingDirectory --value)
    [[ "$active" == "$HOME"/.local/share/isemotalk-web/release-* && -f "$active/server/src/study-census.ts" ]] ||
      { echo 'Deploy the web version containing the census first.' >&2; exit 1; }
    cd "$active"
    exec "$runtime" --import tsx server/src/study-census.ts "$db" "${list[@]}"
    ;;
  prepare)
    [[ $# -eq 3 ]] || usage
    exec python3 -I "$root/scripts/study_schedule.py" "$2" R01 R02 R03 R04 --seed 1203 --kit "$3"
    ;;
  score)
    [[ $# -eq 2 && -d "$2/trials" ]] || usage
    cd "$2"
    report=$(mktemp -d "$PWD/result-XXXXXXXX")
    if ! python3 -I "$root/scripts/study_summary.py" trials --strict --schedule plan.csv --gold gold.csv \
          --cases "$report/cases.csv" > "$report/pending"; then
      rm -f -- "$report/pending"
      rmdir -- "$report" 2>/dev/null || true
      exit 1
    fi
    mv "$report/pending" "$report/summary.json"
    echo "[PASS] $report/summary.json"
    echo "Keep $report/cases.csv private."
    ;;
  *) usage ;;
esac
