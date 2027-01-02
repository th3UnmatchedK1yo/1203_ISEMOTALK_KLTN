#!/usr/bin/env bash
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
git diff --quiet HEAD -- scripts inference/app || { echo '[STOP] modified sources'; exit 1; }
out=$(mktemp -d "$HOME/transfer-results-XXXXXXXX")
echo "[OUT] $out"
git rev-parse HEAD >"$out/revision"
py="$HOME/SER_RIVF2026/envs/r1f_py312_cu130/bin/python"
export OMP_NUM_THREADS=1 MKL_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1 CUDA_VISIBLE_DEVICES=''
export HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1 TOKENIZERS_PARALLELISM=false
unset PYTHONHOME PYTHONPATH
run() {
  local name="$1"
  shift
  if "$@" 2>"$out/$name.err" | tee "$out/$name.log"; then return 0; fi
  echo "[FAIL] $name (private stderr in $out/$name.err)"
  python3 -IB - "$out/$name.err" <<'PY'
import sys,re
from pathlib import Path
lines=Path(sys.argv[1]).read_text(errors="replace").splitlines()
for line in lines[-16:]:
    m=re.search(r'File ".*/(transfer_\w+|p1_dev)\.py", line (\d+)',line)
    if m: print("[TRACE]",*m.groups())
if lines and re.match(r"^[a-zA-Z.]+(Error|Exception):",lines[-1]):print("[ERROR]",lines[-1].split(":")[0])
PY
  return 1
}
run meld python3 -IB -u scripts/transfer_audit.py &
audit=$!
run p1 "$py" -IB -u scripts/p1_dev.py &
cal=$!
P3_LISTEN=f91821a5ecb3-ACCA bash scripts/p3_ftisu.sh cached >"$out/listen.log" 2>"$out/listen.err" &
listen=$!
status=0
wait "$listen" || status=1
grep -E '^\[(HUMAN-ASSISTED|UNRESOLVED|STOP|LISTEN)\]' "$out/listen.log" || { echo '[WARN] listening result unavailable'; status=1; }
if wait "$cal"; then parity=1; else parity=0; status=1; fi
wait "$audit" || status=1
exec 9>"$HOME/.local/share/isemotalk-web/experiment.lock"
flock -n 9 || { echo '[STOP] Another experiment is running'; exit 1; }
gpu() {
  local stats
  stats=$(nvidia-smi -i 0 --query-gpu=memory.free,utilization.gpu --format=csv,noheader,nounits) || return 1
  echo "[GPU] free MiB and utilization $stats"
  awk -F, 'NF==2 && $1+0>=9000 && $2+0<20 {ok=1} END{exit !ok}' <<<"$stats" || { echo '[STOP] GPU busy'; return 1; }
  CUDA_VISIBLE_DEVICES=0 nice -n 12 "$@"
}
if [[ $parity == 1 ]]; then
  run vi gpu "$py" -IB -u scripts/transfer_vi.py "$out" || status=1
else
  echo '[SKIP] v3 requires clean and degraded parity'
fi
pid=$(systemctl --user show isemotalk-ai.service -p MainPID --value)
run fr gpu python3 -IB -u - "$pid" "$out" <<'PY' || status=1
import os,sys,pathlib
env={k:v for k,v in os.environ.items() if k in ("HOME","LANG","PATH","CUDA_VISIBLE_DEVICES","OMP_NUM_THREADS","MKL_NUM_THREADS","OPENBLAS_NUM_THREADS","TOKENIZERS_PARALLELISM","HF_HUB_OFFLINE","TRANSFORMERS_OFFLINE")}
for pair in pathlib.Path('/proc',sys.argv[1],'environ').read_bytes().split(b'\0'):
    k,_,v=pair.partition(b'=')
    if k in (b'ISEMO_PYTHON',b'HF_HOME',b'HF_HUB_CACHE'):env[os.fsdecode(k)]=os.fsdecode(v)
py=env["ISEMO_PYTHON"]
os.execve(py,[py,"-IB","-u","scripts/transfer_fr.py",sys.argv[2]],env)
PY
echo "[DONE] status=$status $out"
exit "$status"
