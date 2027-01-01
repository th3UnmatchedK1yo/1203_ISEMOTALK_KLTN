#!/usr/bin/env bash
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
cuda=''
case "${1:-cached}" in
  gpu|exp2)
    cuda=0
    stats=$(nvidia-smi -i 0 --query-gpu=memory.free,utilization.gpu --format=csv,noheader,nounits)
    echo "[GPU] free MiB, utilization %: $stats"
    awk -F, 'NF==2 && $1+0>=9000 && $2+0<20 {ok=1} END{exit !ok}' <<<"$stats" || { echo "[STOP] GPU busy or memory low"; exit 1; }
    ;;
  cached|full) ;;
  *) exit 2 ;;
esac
active=$(systemctl --user show isemotalk-web.service -p WorkingDirectory --value)
[[ "$active" == "$HOME"/.local/share/isemotalk-web/release-* && -d "$active/node_modules/tsx" ]]
cmp package-lock.json "$active/package-lock.json"
lock=experiment
if [[ ${1:-cached} == cached ]]; then lock=p3-cache; fi
exec 9>"$HOME/.local/share/isemotalk-web/$lock.lock"
flock -w 15 9 || { echo '[STOP] Another experiment is running'; exit 1; }
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
git archive HEAD server/src shared package.json scripts/p3_batch.py inference/app | tar xf - -C "$tmp"
ln -s "$active/node_modules" "$tmp/node_modules"
build=$(git rev-parse HEAD)
pid=$(systemctl --user show isemotalk-ai.service -p MainPID --value)
cd "$tmp"
env -i P3_LISTEN="${P3_LISTEN:-}" HOME="$HOME" PATH="$HOME/.local/isemotalk-node-24.24.0/bin:/usr/bin:/bin" LANG=C.UTF-8 \
 CUDA_VISIBLE_DEVICES="$cuda" HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1 PYTHONDONTWRITEBYTECODE=1 \
 OMP_NUM_THREADS=1 MKL_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1 TOKENIZERS_PARALLELISM=false \
 nice -n 12 timeout -k 20s 3h python3 -I -B - "$pid" "${1:-cached}" "$build" <<'PY'
import os, sys, pathlib
pid,mode,build=sys.argv[1:]
keep={'ISEMO_PYTHON','ISEMO_SER_CONFIG','ISEMO_VNCORENLP_DIR','JAVA_HOME','HF_HOME','HF_HUB_CACHE'}
for pair in pathlib.Path('/proc',pid,'environ').read_bytes().split(b'\0'):
    key,_,value=pair.partition(b'=')
    if os.fsdecode(key) in keep: os.environ[os.fsdecode(key)]=os.fsdecode(value)
py=os.environ['ISEMO_PYTHON']
os.execv(py,[py,'-I','-B','-u','scripts/p3_batch.py',mode,build])
PY
