#!/usr/bin/env bash
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
git diff --quiet HEAD -- scripts server/src shared inference/app || { echo '[STOP] Modified files';exit 1; }
export PATH="$HOME/.local/isemotalk-node-24.24.0/bin:/usr/bin:/bin"
export HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1 TOKENIZERS_PARALLELISM=false
export OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=1 MKL_NUM_THREADS=1 CUDA_VISIBLE_DEVICES=''
unset PYTHONPATH PYTHONHOME
py="$HOME/SER_RIVF2026/envs/r1f_py312_cu130/bin/python"
out="$HOME/.local/share/isemotalk-experiments"
mkdir -p "$out"
exec 9>"$HOME/.local/share/isemotalk-web/experiment.lock"
flock -n 9 || { echo '[STOP] Another experiment is running';exit 1; }
if [[ ${1:-} == live ]]; then
  exec python3 -IB -u scripts/live_vram.py
fi
logs=$(mktemp -d "$out/run-XXXXXXXX")
echo "[OUT] $logs"
git rev-parse HEAD >"$logs/revision"
run() {
  local label="$1"
  shift
  if "$@" 2>"$logs/$label.err" | tee "$logs/$label.log"; then return 0; fi
  echo "[FAIL] $label private stderr $logs/$label.err"
  grep -E '^  File ".*/(scripts|app)/[A-Za-z_0-9]+.py", line [0-9]+' "$logs/$label.err" | tail -5 || true
  return 1
}
run audit "$py" -IB -u scripts/final_check.py audit
if [[ ${1:-} == audit ]]; then exit 0; fi
[[ ${1:-} == batch ]] || exit 2
active=$(systemctl --user show isemotalk-web.service -p WorkingDirectory --value)
[[ "$active" == "$HOME"/.local/share/isemotalk-web/release-* && -d "$active/node_modules/tsx" ]]
cmp package-lock.json "$active/package-lock.json"
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
git archive HEAD scripts server/src shared inference/app package.json | tar xf - -C "$tmp"
ln -s "$active/node_modules" "$tmp/node_modules"
cd "$tmp"
node --import tsx --input-type=module -e "import './server/src/experiments/corpus.ts'"
gpu() {
  local stats pid
  stats=$(nvidia-smi -i 0 --query-gpu=memory.free,utilization.gpu --format=csv,noheader,nounits) || return 1
  echo "[GPU] free MiB and utilization $stats"
  awk -F, 'NF==2 && $1+0>=9000 && $2+0<20 {ok=1} END{exit !ok}' <<<"$stats" || { echo '[STOP] GPU busy';return 1; }
  pid=$(systemctl --user show isemotalk-ai.service -p MainPID --value) || return 1
  CUDA_VISIBLE_DEVICES=0 nice -n 12 python3 -IB -u - "$pid" "$@" <<'PY'
import os,sys,pathlib
env={k:v for k,v in os.environ.items() if k in ("HOME","LANG","PATH","CUDA_VISIBLE_DEVICES","OMP_NUM_THREADS","MKL_NUM_THREADS","OPENBLAS_NUM_THREADS","TOKENIZERS_PARALLELISM","HF_HUB_OFFLINE","TRANSFORMERS_OFFLINE")}
for pair in pathlib.Path('/proc',sys.argv[1],'environ').read_bytes().split(b'\0'):
    k,_,v=pair.partition(b'=')
    if k in (b'ISEMO_PYTHON',b'ISEMO_SER_CONFIG',b'ISEMO_VNCORENLP_DIR',b'JAVA_HOME',b'HF_HOME',b'HF_HUB_CACHE'):env[os.fsdecode(k)]=os.fsdecode(v)
py=env["ISEMO_PYTHON"]
os.execve(py,[py,"-IB","-u",*sys.argv[2:]],env)
PY
}
status=0
run frozen gpu scripts/final_check.py fr || status=1
run onevoice gpu scripts/exp3.py onevoice || status=1
run hive gpu scripts/exp3.py hive || status=1
echo "[DONE] status=$status $logs"
exit "$status"
