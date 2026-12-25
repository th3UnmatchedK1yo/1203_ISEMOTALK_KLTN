#!/usr/bin/env bash
# Run only on an authorized FTISU host. Never opens a tunnel.
set -euo pipefail
cd "$(dirname "$0")/../inference"
: "${ISEMO_EXPECTED_BUNDLE_SHA256:?Set the previously recorded independent frozen manifest digest}"
: "${ISEMO_API_KEY:?Provide a random private inference API key}"
: "${ISEMO_RA_SERVING_CANDIDATE:?Set to 1 only for a PRIVATE candidate smoke test after integrity checks}"
[[ "$ISEMO_RA_SERVING_CANDIDATE" == 1 ]]
PYTHON="${ISEMO_PYTHON:-$HOME/SER_RIVF2026/envs/r1f_py312_cu130/bin/python}"
BUNDLE="${ISEMO_BUNDLE_DIR:-$HOME/research/qdser_kltn/artifacts/model_bundle_v2_2}"
export HF_HUB_OFFLINE=1
export ISEMO_MODE=real ISEMO_ASR=phowhisper_shared ISEMO_ASR_MODEL=vinai/PhoWhisper-base ISEMO_ASR_DEVICE=cuda
# For mono/mixed stereo, use an independently provisioned real diarizer. Never silently replace it with mock.
export ISEMO_DIARIZATION="${ISEMO_DIARIZATION:-pyannote}"
case "$ISEMO_DIARIZATION" in pyannote|none) ;; *) echo 'Invalid real diarization choice'; exit 1;; esac
if [[ "$ISEMO_DIARIZATION" == none ]]; then echo 'Channel-separated stereo only: mono/mixed audio is unassigned, not full real speaker acceptance.'; fi
export ISEMO_SER=checkpoint ISEMO_SER_FACTORY=app.adapters.ra_alser_v2_2:load_ra_alser_v2_2
export ISEMO_SER_CONFIG="$BUNDLE/backbone_manifest.json"
export ISEMO_VNCORENLP_DIR="${ISEMO_VNCORENLP_DIR:-$HOME/research/qdser_kltn/.deps/ra_v2_vncorenlp_assets}"
export ISEMO_ALLOW_PATH_ENDPOINTS=0 ISEMO_ALLOW_UNVERIFIED=0
"$PYTHON" check_frozen_candidate.py "$BUNDLE"
exec "$PYTHON" -m uvicorn app.main:app --host 127.0.0.1 --port 8001 --workers 1
